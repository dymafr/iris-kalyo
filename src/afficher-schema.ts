import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { schemaTri } from "./tri.ts";

// Le schéma JSON que le SDK tire du schéma Zod, tel qu’il part vers l’API :
//   npm run schema-tri
console.log(JSON.stringify(zodOutputFormat(schemaTri).schema, null, 2));
