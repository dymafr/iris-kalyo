---
# Le traitement de nuit : chaque nuit, à 4 h, heure de Paris, une session
# d’Iris Nuit démarre avec la file de nuit montée et le message ci-dessous.
# ant apply remplace chaque chemin par l’ID qu’il connaît (l’agent, épinglé
# sur sa dernière version, l’environnement, le store).
name: Traitement de nuit
description: Instruit chaque nuit les réclamations déposées dans la journée, et prépare les décisions que les conseillers valident le matin.
agent: ../agents/iris-nuit.md
environment_id: ../environments/nuit.yaml
resources:
  - path: ../memory_stores/file-de-nuit.yaml
    access: read_write
    instructions: >-
      La file de nuit. Les dossiers à instruire sont sous a-instruire/, une
      journée par dossier ; les décisions s’écrivent sous instruites/, au même
      chemin ; les CGV et la grille de chaque boutique sont sous boutiques/.
schedule:
  type: cron
  # 4 h, pas entre 1 h et 3 h : au passage à l’heure d’été ou d’hiver, ces
  # heures-là sautent ou se répètent à Paris
  expression: "0 4 * * *"
  timezone: Europe/Paris
budget:
  # 3 $ au plus par nuit, au prix public : le montant est en cents
  type: limit
  max_list_cost: {amount: "300", currency: USD}
---

Instruis chaque dossier de a-instruire/ qui n’a pas encore sa décision sous instruites/, au même chemin. Puis écris le bilan de la nuit.
