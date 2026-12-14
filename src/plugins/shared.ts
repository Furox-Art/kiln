import type { ApiModel, Operation, Param, ParamLocation } from '../ir.ts';
import { pascal, RUNTIME_EXPORTS, unique } from '../naming.ts';

const IGNORED_HEADERS = new Set(['accept', 'content-type', 'authorization']);

export function inputParams(op: Operation, location: ParamLocation): Param[] {
  return op.params.filter(
    (param) => param.in === location && !(location === 'header' && IGNORED_HEADERS.has(param.name.toLowerCase())),
  );
}

export interface OperationNames {
  args: string;
  result: string;
  hasArgs: boolean;
  required: boolean;
}

export function operationNames(model: ApiModel): Map<string, OperationNames> {
  const taken = new Set<string>(RUNTIME_EXPORTS);
  const names = new Map<string, OperationNames>();
  for (const op of model.operations) {
    const base = pascal(op.id);
    const inputs = (['path', 'query', 'header'] as const).flatMap((location) => inputParams(op, location));
    names.set(op.id, {
      args: unique(`${base}Args`, taken),
      result: unique(`${base}Result`, taken),
      hasArgs: inputs.length > 0 || Boolean(op.body),
      required: inputs.some((param) => param.required) || Boolean(op.body?.required),
    });
  }
  return names;
}
