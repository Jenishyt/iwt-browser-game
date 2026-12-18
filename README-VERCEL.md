# Deploying Sine Rider on Vercel (from GitHub)

1. Push this folder to a GitHub repository.
2. On vercel.com choose Add New -> Project, import the repository, leave every setting as it is, press Deploy.
3. Open the link Vercel gives you: /index.html is the solo game, /race.html is the multiplayer race.

Vercel cannot run PHP, so the folder api/ holds the same two servers written in JavaScript
(api/scores.js = api.php, api/room.js = room.php). vercel.json maps /api.php and /room.php to them,
so the game code did not change. Keep the .php files for the assignment; Vercel ignores them.

## Make scores and rooms permanent (recommended, free)
Vercel functions have no disk, so without a database data is kept in memory and can reset.
1. In the Vercel project open Storage -> Create/Connect -> Upstash Redis (free plan).
2. Connect it to the project. Vercel adds KV_REST_API_URL and KV_REST_API_TOKEN automatically.
3. Redeploy. The leaderboard and race rooms are now shared and permanent.

Optional: add an environment variable SR_SECRET (any long random text) to sign the run tokens.
