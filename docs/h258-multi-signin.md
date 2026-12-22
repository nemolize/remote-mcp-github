# H-258: many sign-ins per user

- `src/grant.ts`: `revokeExistingGrants: false`, and no GitHub OAuth token in `props`.
- `src/app-token.ts`: GitHub App installation token, cached, renewed 5 min before the 1 h expiry.
- `src/mcp/server.ts`: API calls run as the App; `GET /user` becomes `GET /users/<login>`;
  created issues and comments get the footer `Opened via connector by @<login>`.
- `src/index.ts`: access token 4 h, refresh token 30 d.
- Secrets (names only): `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY`. Optional var `GITHUB_APP_INSTALLATION_ID`.
