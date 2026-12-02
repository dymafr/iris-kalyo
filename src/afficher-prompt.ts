import { parseArgs } from "node:util";
import { chargerBoutique, construirePromptSysteme } from "./prompt.ts";

// Affiche le prompt système d’une boutique, sans appeler l’API :
// npm run prompt -- --boutique bivouac-boreal
const { values } = parseArgs({
  options: {
    boutique: { type: "string", default: "atelier-lumen" },
  },
});

console.log(construirePromptSysteme(chargerBoutique(values.boutique)));
