# Public website and documentation

Run `node website/build.mjs` from the repository root. This builds independent static directories under `artifacts/core-web/landing` and `artifacts/core-web/docs`. The optional first argument changes the output directory.

Serve the landing output at `kosmoscore.app` and the documentation output at `docs.kosmoscore.app`. Set the static host to resolve directory indexes. No API, database, environment secrets, or access to the private source repository is needed at runtime. The login console remains a separate self-hosted deployment with its own origin.

Edit landing content in `build.mjs` and the documentation topics in `guides.mjs`. The build derives the documentation sidebar and search catalog from the guides and reads the current release version from the repository's `VERSION` file. The hosted Sites preview domains remain available for cross-navigation before custom DNS activates.
