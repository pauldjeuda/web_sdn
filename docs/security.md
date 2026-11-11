# Sécurité

Les points en place incluent une validation Zod des identifiants, les cookies de session `httpOnly`/`SameSite=Strict`, des jetons JWT RS256, des mots de passe argon2id, un jeton double-submit CSRF, des en-têtes Helmet, une limitation simple des tentatives de connexion avec Redis et des niveaux de rôles.

Limites connues : les migrations et privilèges SQL d’audit ne sont pas encore présents ; le registre de routes RBAC, la chaîne d’audit, la révocation distribuée, le mTLS et les tests de sécurité sont à réaliser. Les clés JWT sont locales à `keys/` et exclues de Git. Aucun secret ne doit être ajouté au dépôt.
