"""The whole client runtime. Needs httpx and pydantic 2, on Python 3.10 or later."""

from __future__ import annotations

import datetime as _dt
import enum
import inspect
import json
import re
import uuid as _uuid
from dataclasses import dataclass, field
from typing import Any, AsyncIterator, Awaitable, Callable, Iterator, Mapping, Union
from urllib.parse import quote, urlencode

import httpx
from pydantic import BaseModel, ConfigDict, Discriminator, TypeAdapter, ValidationError

Headers = Union[Mapping[str, str], Callable[[], Mapping[str, str]], None]
AsyncHeaders = Union[Mapping[str, str], Callable[[], Union[Mapping[str, str], Awaitable[Mapping[str, str]]]], None]


class Model(BaseModel):
    """The base of every generated model. A field can be set by its Python name or by its name in the API."""

    model_config = ConfigDict(populate_by_name=True, defer_build=True)


def discriminator(prop: str, mapping: dict[str, str]) -> Discriminator:
    """Chooses the model of a union from one property: `mapping` is that property's value to the model's name."""

    def pick(value: Any) -> str | None:
        if isinstance(value, Mapping):
            return mapping.get(str(value.get(prop)))
        return type(value).__name__

    return Discriminator(pick)


class ApiError(Exception):
    """Raised for any error response. `error` is the body, as its model when the spec documents one."""

    def __init__(self, status: int, error: Any, response: httpx.Response) -> None:
        super().__init__(f"Request failed with status {status}")
        self.status = status
        self.error = error
        self.response = response


@dataclass(frozen=True, eq=False)
class Operation:
    id: str
    method: str
    path: str
    responses: Mapping[str, tuple[str, Any]]
    body: tuple[str, str] | None = None
    styles: Mapping[str, str] = field(default_factory=dict)


_SEPARATORS = {"csv": ",", "pipe": "|", "space": " "}
_adapters: dict[int, tuple[Any, TypeAdapter[Any]]] = {}


def _adapter(tp: Any) -> TypeAdapter[Any]:
    found = _adapters.get(id(tp))
    if found is None:
        found = _adapters[id(tp)] = (tp, TypeAdapter(tp))
    return found[1]


def _plain(value: Any) -> Any:
    """Turns models, dates and so on into what `json.dumps` accepts."""
    if isinstance(value, BaseModel):
        return value.model_dump(mode="json", by_alias=True, exclude_unset=True)
    if isinstance(value, Mapping):
        return {str(key): _plain(item) for key, item in value.items()}
    if isinstance(value, (list, tuple, set, frozenset)):
        return [_plain(item) for item in value]
    if isinstance(value, (_dt.datetime, _dt.date, _dt.time)):
        return value.isoformat()
    if isinstance(value, _uuid.UUID):
        return str(value)
    if isinstance(value, enum.Enum):
        return value.value
    return value


def _text(value: Any) -> str:
    value = _plain(value)
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, list):
        return ",".join(_text(item) for item in value)
    if isinstance(value, dict):
        return json.dumps(value, separators=(",", ":"))
    return str(value)


def _flat(value: Mapping[str, Any]) -> str:
    """An object as the OpenAPI `simple` and unexploded `form` styles write it: `b,1,c,2`."""
    return ",".join(part for name, item in value.items() if item is not None for part in (name, _text(item)))


def _pairs(values: Any, styles: Mapping[str, str], spread: bool = False) -> list[tuple[str, str]]:
    """
    Flattens query parameters or form fields. Lists repeat the key (`a=1&a=2`) unless the spec asks for
    another style. With `spread`, as for query parameters, an object's properties become parameters of
    their own (`b=1&c=2`). Objects inside them, and in form fields, use brackets (`a[b]=1`).
    """
    out: list[tuple[str, str]] = []

    def walk(key: str, value: Any, indexed: bool) -> None:
        if value is None:
            return
        if isinstance(value, list):
            for index, item in enumerate(value):
                walk(f"{key}[{index}]" if indexed else key, item, indexed)
        elif isinstance(value, dict):
            for name, item in value.items():
                walk(f"{key}[{name}]", item, True)
        else:
            out.append((key, _text(value)))

    for key, value in (_plain(values) or {}).items():
        style = styles.get(key, "")
        separator = _SEPARATORS.get(style)
        if value is None:
            continue
        if style == "json":
            out.append((key, json.dumps(value, separators=(",", ":"))))
        elif separator and isinstance(value, list):
            out.append((key, separator.join(_text(item) for item in value)))
        elif style == "csv" and isinstance(value, dict):
            out.append((key, _flat(value)))
        elif spread and not style and isinstance(value, dict):
            for name, item in value.items():
                walk(name, item, False)
        else:
            walk(key, value, style == "deep")
    return out


def _parts(body: Any) -> list[tuple[str, Any]]:
    """Multipart fields. Bytes and open files are sent as files, everything else as text."""
    fields = body.model_dump(by_alias=True, exclude_unset=True) if isinstance(body, BaseModel) else dict(body)
    parts: list[tuple[str, Any]] = []
    for key, value in fields.items():
        for item in value if isinstance(value, list) else [value]:
            if item is None:
                continue
            if isinstance(item, (bytes, bytearray, tuple)) or hasattr(item, "read"):
                parts.append((key, item))
            else:
                parts.append((key, (None, _text(item))))
    return parts


def _build(
    op: Operation,
    base_url: str,
    defaults: Mapping[str, str] | None,
    path: Mapping[str, Any] | None,
    query: Mapping[str, Any] | None,
    headers: Mapping[str, Any] | None,
    body: Any,
) -> dict[str, Any]:
    """The arguments for `httpx.Client.request`."""
    filled = re.sub(r"\{([^}]+)\}", lambda match: quote(_text((path or {}).get(match.group(1))), safe=""), op.path)
    base = base_url.rstrip("/")
    url = base + ("" if filled == "/" and base else filled)
    search = urlencode(_pairs(query, op.styles, spread=True))
    if search:
        url += "?" + search

    merged = httpx.Headers(dict(defaults or {}))
    for key, value in (headers or {}).items():
        if value is not None:
            plain = _plain(value)
            merged[key] = _flat(plain) if isinstance(plain, dict) else _text(plain)

    request: dict[str, Any] = {"method": op.method, "url": url, "headers": merged}
    if body is None or op.body is None:
        return request
    kind, content_type = op.body
    if kind == "multipart":
        request["files"] = _parts(body)
        return request
    if kind == "json":
        request["content"] = json.dumps(_plain(body), separators=(",", ":")).encode()
    elif kind == "form":
        request["content"] = urlencode(_pairs(body, op.styles)).encode()
    elif kind == "text":
        request["content"] = str(body).encode()
    else:
        request["content"] = body
    if "content-type" not in merged:
        merged["content-type"] = content_type
    return request


def _match(op: Operation, response: httpx.Response) -> tuple[str, Any]:
    status = str(response.status_code)
    found = op.responses.get(status) or op.responses.get(status[0] + "XX") or op.responses.get("default")
    if found:
        return found
    content_type = response.headers.get("content-type", "")
    if not content_type:
        return ("empty", None)
    if re.search(r"[/+]json", content_type, re.I):
        return ("json", None)
    if re.match(r"text/", content_type, re.I):
        return ("text", None)
    return ("binary", None)


def _read(kind: str, tp: Any, response: httpx.Response) -> Any:
    if kind == "empty" or response.status_code in (204, 205):
        return None
    if kind == "binary":
        return response.content
    if kind == "text" or kind.startswith("sse"):
        return response.text
    if not response.content:
        return None
    if tp is not None:
        return _adapter(tp).validate_json(response.content)
    try:
        return response.json()
    except ValueError:
        return response.text


def _parse(op: Operation, response: httpx.Response) -> Any:
    """The body of a success response. An error response is raised as `ApiError`."""
    kind, tp = _match(op, response)
    if response.is_success:
        return _read(kind, tp, response)
    try:
        error = _read(kind, tp, response)
    except ValidationError:
        error = _read(kind, None, response)
    raise ApiError(response.status_code, error, response)


class _Events:
    """Reads server-sent events one line at a time. Feed it an empty line at the end, for an event the stream ends on."""

    def __init__(self, op: Operation, response: httpx.Response) -> None:
        self.kind, self.tp = _match(op, response)
        self.data: list[str] = []

    def feed(self, line: str) -> list[Any]:
        if line.startswith("data:"):
            self.data.append(line[5:].removeprefix(" "))
        if line or not self.data:
            return []
        data = "\n".join(self.data)
        self.data = []
        if self.kind == "sse-text":
            return [data]
        if self.tp is not None:
            return [_adapter(self.tp).validate_json(data)]
        try:
            return [json.loads(data)]
        except ValueError:
            return [data]


class BaseClient:
    """
    A blocking client. Pass `http_client` to control timeouts, proxies, retries or transport;
    `headers` can be a function, called before every request (for auth tokens).
    """

    def __init__(
        self,
        base_url: str,
        *,
        headers: Headers = None,
        timeout: float | None = 30.0,
        http_client: httpx.Client | None = None,
    ) -> None:
        self.base_url = base_url
        self._headers = headers
        self._owned = http_client is None
        self._http = http_client or httpx.Client(timeout=timeout, follow_redirects=True)

    def close(self) -> None:
        if self._owned:
            self._http.close()

    def __enter__(self):
        return self

    def __exit__(self, *_: Any) -> None:
        self.close()

    def _args(self, op: Operation, path: Any, query: Any, headers: Any, body: Any) -> dict[str, Any]:
        defaults = self._headers() if callable(self._headers) else self._headers
        return _build(op, self.base_url, defaults, path, query, headers, body)

    def _request(self, op: Operation, *, path: Any = None, query: Any = None, headers: Any = None, body: Any = None) -> Any:
        return _parse(op, self._http.request(**self._args(op, path, query, headers, body)))

    def _stream(
        self, op: Operation, *, path: Any = None, query: Any = None, headers: Any = None, body: Any = None
    ) -> Iterator[Any]:
        with self._http.stream(**self._args(op, path, query, headers, body)) as response:
            if not response.is_success:
                response.read()
                _parse(op, response)
            events = _Events(op, response)
            for line in response.iter_lines():
                yield from events.feed(line)
            yield from events.feed("")


class AsyncBaseClient:
    """
    An asyncio client. Pass `http_client` to control timeouts, proxies, retries or transport;
    `headers` can be a function, plain or async, called before every request (for auth tokens).
    """

    def __init__(
        self,
        base_url: str,
        *,
        headers: AsyncHeaders = None,
        timeout: float | None = 30.0,
        http_client: httpx.AsyncClient | None = None,
    ) -> None:
        self.base_url = base_url
        self._headers = headers
        self._owned = http_client is None
        self._http = http_client or httpx.AsyncClient(timeout=timeout, follow_redirects=True)

    async def aclose(self) -> None:
        if self._owned:
            await self._http.aclose()

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_: Any) -> None:
        await self.aclose()

    async def _args(self, op: Operation, path: Any, query: Any, headers: Any, body: Any) -> dict[str, Any]:
        defaults = self._headers() if callable(self._headers) else self._headers
        if inspect.isawaitable(defaults):
            defaults = await defaults
        return _build(op, self.base_url, defaults, path, query, headers, body)

    async def _request(self, op: Operation, *, path: Any = None, query: Any = None, headers: Any = None, body: Any = None) -> Any:
        return _parse(op, await self._http.request(**await self._args(op, path, query, headers, body)))

    async def _stream(
        self, op: Operation, *, path: Any = None, query: Any = None, headers: Any = None, body: Any = None
    ) -> AsyncIterator[Any]:
        async with self._http.stream(**await self._args(op, path, query, headers, body)) as response:
            if not response.is_success:
                await response.aread()
                _parse(op, response)
            events = _Events(op, response)
            async for line in response.aiter_lines():
                for event in events.feed(line):
                    yield event
            for event in events.feed(""):
                yield event
