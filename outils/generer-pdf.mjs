// Imprime en PDF les documents écrits en HTML dans outils/pdf/ : la politique de
// retour de chaque boutique et des factures de commandes. Chaque page HTML dit
// où ranger son PDF (<meta name="sortie">). Les PDF sont commités : ce script ne
// sert qu’à les refaire après une modification.
//   npm install --no-save playwright && npx playwright install chromium
//   node outils/generer-pdf.mjs
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";

const dossier = "outils/pdf";
const navigateur = await chromium.launch();
const page = await navigateur.newPage();

for (const fichier of readdirSync(dossier).filter((nom) => nom.endsWith(".html"))) {
  const html = readFileSync(join(dossier, fichier), "utf8");
  const sortie = /<meta name="sortie" content="([^"]+)">/.exec(html)?.[1];
  const pied = /<meta name="pied" content="([^"]+)">/.exec(html)?.[1] ?? "";
  if (!sortie) throw new Error(`${fichier} : <meta name="sortie"> manquant`);

  mkdirSync(dirname(sortie), { recursive: true });
  await page.goto(pathToFileURL(resolve(dossier, fichier)).href);
  await page.pdf({
    path: sortie,
    format: "A4",
    margin: { top: "18mm", bottom: "20mm", left: "18mm", right: "18mm" },
    printBackground: true,
    displayHeaderFooter: true,
    headerTemplate: "<span></span>",
    // Le numéro de page imprimé en bas de chaque page
    footerTemplate: `<div style="width:100%;margin:0 18mm;font:8px Inter,sans-serif;color:#777;display:flex;justify-content:space-between"><span>${pied}</span><span>Page <span class="pageNumber"></span> sur <span class="totalPages"></span></span></div>`,
  });
  console.log(`${fichier} → ${sortie}`);
}

await navigateur.close();
