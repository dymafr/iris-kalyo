// Importé en premier par les tests du banc d’essai : la base des
// conversations se lit à l’import de src/conversations.ts. Le banc travaille
// sur une base en mémoire, jamais sur donnees/iris.sqlite. Aucune vraie clé :
// les tests qui appellent l’API passent par une fausse API, sur un port libre.
process.env.IRIS_BASE = ":memory:";
process.env.ANTHROPIC_API_KEY = "cle-factice";
// Les réponses d’Iris portent le pseudonyme du client : un secret de test
process.env.IRIS_PSEUDONYMES_SECRET = "secret-de-test-du-banc";
