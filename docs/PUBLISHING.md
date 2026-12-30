# Publicar MLog

## VS Code Marketplace / Open VSX
```bash
cd packages/extension
npx vsce package --no-dependencies --allow-missing-repository   # VSIX local
VSCE_PAT=... npx vsce publish --no-dependencies                 # Marketplace
npx ovsx publish ../../dist/mlog-0.3.0.vsix -p "$OVSX_TOKEN"    # Open VSX
```
Ajusta `publisher` en `packages/extension/package.json` a tu publisher real antes de publicar.

## npm
```bash
cd packages/runtime && npm publish --access public   # mlog runtime/CLI
cd packages/mcp && npm publish --access public       # mlog MCP server (bundled)
```
Los paquetes `runtime` y `mcp` ya incluyen `files`/bundle autónomo; el hook no tiene dependencias.

## GitHub Action
`.github/actions/mlog-check/action.yml` es una composite action lista para usar desde otro workflow:
```yaml
- uses: actions/checkout@v4
- uses: actions/setup-node@v4
  with: { node-version: 22 }
- run: npm ci && npm run build
- run: npx playwright test   # o tus tests con MLog
- uses: ./.github/actions/mlog-check
  with:
    project: .
    since: 30m
    baseline: mlog-baseline.json
    update-baseline: false
```
La action sube `mlog-report.html` como artifact; en PR puedes comentarlo con `gh pr comment --body-file mlog-report.html` adaptado a texto.
