import Anthropic from "@anthropic-ai/sdk";
import { calculerCout } from "./cout.ts";
import { blocPiece, lirePiece } from "./pieces.ts";
import { MODELE } from "./repondre.ts";
import { MODELE_TRI } from "./tri.ts";
import { creerClient } from "./client.ts";

// Ce que coûte une image envoyée à Claude, comptée avant l’envoi :
//   npm run jetons-image -- conversations/photos/boite-the-cabossee.jpg [autres images…]
const chemins = process.argv.slice(2);
if (chemins.length === 0) {
  console.error("Usage : npm run jetons-image -- <image> [autres images…]");
  process.exit(1);
}

// La largeur et la hauteur d’une image, lues dans son en-tête (PNG ou JPEG)
function dimensions(image: Buffer): { largeur: number; hauteur: number } {
  if (image.toString("ascii", 1, 4) === "PNG") {
    return { largeur: image.readUInt32BE(16), hauteur: image.readUInt32BE(20) };
  }
  // JPEG : on saute de segment en segment jusqu’à celui qui décrit l’image (SOF)
  for (let position = 2; position < image.length; position += 2 + image.readUInt16BE(position + 2)) {
    const marqueur = image[position + 1] ?? 0;
    if (marqueur >= 0xc0 && marqueur <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marqueur)) {
      return { hauteur: image.readUInt16BE(position + 5), largeur: image.readUInt16BE(position + 7) };
    }
  }
  throw new Error("Dimensions introuvables : seuls les PNG et les JPEG sont lus ici");
}

const anthropic = creerClient();
const question: Anthropic.TextBlockParam = { type: "text", text: "Que montre cette photo ?" };
const compter = async (contenu: Anthropic.ContentBlockParam[]) =>
  (await anthropic.messages.countTokens({ model: MODELE, messages: [{ role: "user", content: contenu }] }))
    .input_tokens;

// La même question sans puis avec l’image : la différence, c’est elle
const sansImage = await compter([question]);
for (const chemin of chemins) {
  const piece = lirePiece(chemin);
  const { largeur, hauteur } = dimensions(Buffer.from(piece.donnees, "base64"));
  const jetons = (await compter([blocPiece(piece), question])) - sansImage;
  // Une image coûte environ un jeton par carré de 28 × 28 pixels
  const estimation = Math.ceil(largeur / 28) * Math.ceil(hauteur / 28);
  const cout = (modele: string) => calculerCout(modele, { input_tokens: jetons, output_tokens: 0 });

  console.log(`\n${chemin}`);
  console.log(`  ${largeur} × ${hauteur} pixels, ${Math.round((piece.donnees.length * 3) / 4 / 1024)} Ko`);
  console.log(`  Estimation : ${Math.ceil(largeur / 28)} × ${Math.ceil(hauteur / 28)} = ${estimation} jetons`);
  console.log(`  Compté par l’API : ${jetons} jetons`);
  console.log(`  Coût en entrée : ${cout(MODELE).toFixed(5)} $ avec ${MODELE}, ${cout(MODELE_TRI).toFixed(5)} $ avec ${MODELE_TRI}`);
}
