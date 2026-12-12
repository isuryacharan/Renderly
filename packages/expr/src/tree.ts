// The expression as a plain tree of data, for a host that has to send it to a worker or add its
// own functions (property expressions in `@renderly/core`). Packs use the opaque form in `index.ts`.

export { evaluateTree, type HostCall } from "./evaluate";
export { type ExpressionFunction, finite } from "./functions";
export { type Node, parseTree, variableProblem } from "./parser";
