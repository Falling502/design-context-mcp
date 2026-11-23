# Third-party notices

## Figma Console MCP

Repository: https://github.com/southleft/figma-console-mcp

Pinned revision: `5ef4df3791606b8e1f877557ec0dde4796250b44`

Adapted portions: the local WebSocket `{ id, method, params }` / `{ id, result, error }` request envelope, `FILE_INFO` registration, responses bound to the originating socket/file, the plugin UI postMessage relay, `DEEP_GET_COMPONENT` mixed-font segment extraction, and `CAPTURE_SCREENSHOT`'s actual `node.exportAsync` / `figma.base64Encode` export mechanism. Files: `src/figma-bridge-server.ts`, `figma-plugin/code.js`, `figma-plugin/ui.html`.

Changes: a read-only allowlist, shared loopback broker with local pairing, exact file/session/revision and node checks, original PNG 1x without upstream 1568px downscaling, SVG and original image-fill bytes, no REST dependency, no cloud relay, no design writes, and no arbitrary code execution. The upstream screenshot-named command is exposed here as an official node export, not a browser screenshot. The original project is not bundled or claimed as implemented in full.

MIT License

Copyright (c) 2025 Figma Console MCP Contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Scripter integration

Public community plugin: https://www.figma.com/community/plugin/757836922707087381/scripter

Source/API reference: https://github.com/rsms/scripter at `2e0444a5976c28fee0f112356f144cfe4113bcb6`, `src/common/scripter-env.d.ts` and `src/app/example-scripts.ts`.

`figma-plugin/scripter-worker.js` and the generated web wrapper use Scripter's documented `createWindow`, `send`, `recv`, `onmessage` and waitable worker interface. Scripter itself is not bundled or republished; users run the published community plugin in Figma. This integration does not claim that the public plugin's current browser runtime has been accepted before live verification.
