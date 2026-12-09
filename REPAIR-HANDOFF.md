# Private owner package

Extract into an empty directory. This is the updated owner archive, with its original license and restricted third-party payload retained only for private owner use. It contains no generated builds, dependency directories, Git object store or deployment credentials. Do not redistribute it or publish it to Cloudflare or GitHub unless rights and release checks are cleared. Read RELEASE-STATUS.md for the exact repaired/open issue status, validation and deployment decision.

From `blackbird-owner/`, install the locked Node dependencies with `npm ci` and (for all qualification tests) `npm ci --prefix tools/da40-tooling`, then run `npm test` and `npm run build`. For private local use run `npm run dev -- --host 127.0.0.1`. No automatic deploy is necessary to use the archive locally.
