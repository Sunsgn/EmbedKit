# EmbedKit local proxy

This local agent connects the browser UI to local tools, system file pickers, serial ports, AI servers, and raw TCP/UDP devices.
It listens on `127.0.0.1:9999`; HTTP proxy targets remain restricted to known loopback AI ports.

Ordinary users should download the self-contained package from GitHub Releases and run `start-agent.cmd` on Windows or `./start-agent.sh` on Linux/macOS. The package includes its Node runtime and platform-native serial dependency. See [Local Agent installation](../project_files/docs/LOCAL_AGENT_INSTALLATION.md) for checksum, fallback, and release details.

Network debugging endpoints create bounded TCP client or UDP sessions, retain at most 2,000 events per session, and allow at most 16 sessions. They are only callable from configured browser origins.

## Windows serial driver diagnostics

`GET /api/serial/drivers` combines the native serial-port inventory with `pnputil.exe /enum-devices /problem 28 /deviceids`. It records the USB VID/PID evidence, distinguishes ready and missing-driver states, and matches only a bounded registry of manufacturer-owned HTTPS support pages. Unknown VID/PID values remain unknown rather than being guessed. The scan is limited to 64 devices and 16 hardware IDs per device and does not require administrator elevation.

`POST /api/serial/drivers/install` accepts only a short-lived file selection token created by the system picker, requires explicit `{ "confirmed": true }`, accepts only an existing `.inf` file up to 10 MiB, and invokes `pnputil.exe /add-driver <selected INF> /install` without a shell. Windows may require the Local Agent to be started as administrator. The response omits the absolute path, records bounded command evidence, and rescans devices after success. EmbedKit does not silently download or install a guessed third-party driver; users download from the matched official manufacturer page and explicitly select the extracted INF.

```powershell
npm start
```

Optional comma-separated settings:

- `EMBEDKIT_ALLOWED_ORIGINS`: browser origins allowed to call the proxy
- `EMBEDKIT_ALLOWED_TARGETS`: complete target origins such as `http://127.0.0.1:9000`
- `EMBEDKIT_PROXY_HOST`: listening address; keep `127.0.0.1` unless LAN access is intentional
- `EMBEDKIT_PROXY_PORT`: listening port
- `EMBEDKIT_MAX_REQUEST_BYTES`: maximum request size for ordinary Local Agent APIs (default 2 MiB)
- `EMBEDKIT_MAX_AI_PROXY_REQUEST_BYTES`: maximum request size for the allowlisted AI forwarding endpoint (default 18 MiB, sized for bounded multimodal requests); when omitted, an explicitly configured `EMBEDKIT_MAX_REQUEST_BYTES` remains the compatibility fallback
- `EMBEDKIT_MAX_SELECTED_FILE_BYTES`: maximum size of a file authorized for chunked reading (default 512 MiB)

For a custom local server, add its origin explicitly instead of enabling arbitrary URL forwarding.

Build output diagnostics are normalized for GCC/Clang `file:line:column`, Keil/Arm Compiler and MSVC `file(line,column)`, and IAR quoted-file formats. Only lines with explicit file and line evidence become source-navigation diagnostics; linker summaries and ordinary log lines remain plain output.

## Official part-document discovery

`GET /api/parts/documents?part=...&manufacturer=...&productUrl=...` reads only registered manufacturer HTTPS domains. It follows at most two same-manufacturer redirects, visits at most three bounded HTML pages, reads at most 2 MiB per page, and returns at most 24 official PDF links with document type, exact-model or family scope, discovery page, failures, and discovery time. Results are cached in memory for ten minutes.

The optional `productUrl` is accepted only when its host belongs to the resolved manufacturer adapter. Unknown manufacturers, blocked pages, dynamic sites, timeouts, and pages without identifiable PDF anchors return an explicit empty or partial result; the Agent does not substitute aggregator links or label search results as verified PDFs. It returns links rather than downloading or permanently storing copyrighted documents.

AI CLI messages use an inactivity timeout rather than a total runtime limit. Any stdout or stderr activity restarts the deadline. The default is 1800000 ms and can be changed at Agent startup with `EMBEDKIT_AI_CLI_IDLE_TIMEOUT_MS`; accepted values are 60000 through 3600000 ms. A message request may also supply `idleTimeoutMs` in the same range. The browser adds no independent fixed deadline, and users can still cancel a running request explicitly.

AI CLI session creation accepts an optional `model` ID. An empty value preserves the CLI account or machine default; a non-empty value is validated as a bounded identifier and passed as a separate `--model` argument to Codex CLI or Claude Code CLI. Changing the tool or model creates an isolated session while reusing only the authorized project directory, so vendor conversation context is not silently mixed across models. EmbedKit records the requested model but does not infer a concrete model from natural-language `/model` replies.

While a CLI request is running, the session status exposes at most 64 KiB of adapter-approved assistant preview text together with bounded activity metadata. Raw command events and stderr are not exposed as chat content. Every task also receives presentation requirements to separate verified conclusions, evidence-based inference and unknowns, highlight an explicit conclusion section, and use a Markdown comparison table when multiple options or results need comparison.

Codex JSONL output is processed incrementally: the Agent retains only the session identifier, structured errors, and final assistant messages. Large command-execution events still update activity and idle monitoring but are not accumulated in memory. Retained output remains limited to 1 MiB; other adapters use the same bounded capture and return `AI_CLI_OUTPUT_LIMIT` if their parseable response exceeds it.

The Agent also retains the latest bounded assistant message with the in-memory CLI session. The engineering workspace stores only the opaque session ID and observed turn count in the current browser tab, so a frontend reload can reattach to a running request and recover its completed answer. Explicit close or Agent restart still ends this recovery path; no source text or local path is persisted by the browser session record.

AI CLI access defaults to `read-only`. A message can explicitly request `workspace-write` for the already authorized project directory. Codex receives its bounded `workspace-write` sandbox, while Claude Code receives `acceptEdits`; neither adapter enables unrestricted access or permission bypass. Unsupported access modes are rejected before a process starts.

`GET /api/parts/document-content?url=...` reads one discovered official PDF for the in-app document workspace. The URL must use HTTPS and match a registered manufacturer domain. The Agent follows at most two redirects that remain within that manufacturer's registered domains, applies a 20-second request timeout and a 50 MiB response limit, and verifies the `%PDF-` file signature before returning bytes. It exposes the final source URL in `X-EmbedKit-Source-Url`; blocked hosts, cross-manufacturer redirects, oversized responses, timeouts, and non-PDF content return structured errors. Content is streamed to the requesting browser session and is not persisted by the Agent.

The test suite also builds a minimal public C source with an installed GNU toolchain, generates real MAP/ELF/BIN/Intel HEX artifacts in a temporary directory, analyzes them, and removes them. It never downloads a compiler or commits generated firmware. See `project_files/docs/TOOLCHAIN_ARTIFACT_FIXTURES.md` for platform and proprietary-toolchain boundaries.

## Controlled local path selection

`POST /api/files/select` accepts only `{ "kind": "file" }` or `{ "kind": "directory" }`. It opens the operating-system picker and returns the path explicitly selected by the user. A caller cannot submit a path for the Agent to approve, and the Agent validates that the selected result exists and matches the requested type.

Windows uses the native PowerShell/Windows Forms dialog, macOS uses `osascript`, and Linux uses `zenity`. Cancelling returns `{ "cancelled": true }` without changing the current UI configuration. This endpoint selects a path only; it does not read, upload, modify, or delete the selected content.

File selections also receive a random, short-lived `selectionId`. `GET /api/files/selections/:id` returns metadata without exposing a new path, `GET /api/files/selections/:id/chunk?offset=0&length=262144` reads at most 256 KiB as base64, and `DELETE /api/files/selections/:id` revokes access. Tokens expire after 15 minutes, are held only in memory, and become invalid if the selected file changes size. No endpoint accepts an arbitrary path for file reading.

The project-creation UI uses an embedded directory browser instead of the operating-system picker. `POST /api/files/directory-browser/sessions` discovers readable local roots, and opaque node IDs allow bounded child-directory navigation. An optional JSON `bindingId` opens a verified project binding as the initial directory; an unavailable or changed binding returns an error. The browser cannot submit a path. `POST /api/files/directory-browser/nodes/:nodeId/directories` creates one validated child directory beneath an issued node, while `POST /api/files/directory-browser/nodes/:nodeId/select` converts an issued node into a short-lived directory selection. Sessions expire after five minutes, expose at most 256 child directories per listing and 2,048 nodes total, and reject links. Directory creation rejects traversal, unsupported characters, operating-system reserved names, portable case collisions, and concurrent writes to the same parent.

`POST /api/projects/scan` accepts only a currently authorized directory `selectionId`. It scans at most 5,000 files, 12 directory levels and 10 seconds; skips version-control data, dependency trees, common build caches and symbolic links; and returns only bounded relative-path inventory, deterministic IDE/build-system/framework evidence, unknown items, warnings and BIN/HEX/ELF/MAP/SREC metadata. It does not return source contents or an absolute root path. Unrecognized source trees safely degrade to a generic source project instead of being guessed as a known platform.

`POST /api/projects/directories` accepts only a currently authorized parent-directory `selectionId` plus one project directory name. The Agent validates portable characters, Windows reserved names, case-folded sibling conflicts and the selected parent type, then uses an exclusive non-recursive create. It creates only the new empty project root; it does not generate chip, RTOS, IDE, build-system or business templates. If browser-side project persistence fails, `DELETE /api/projects/directories/:operationId` removes only that operation's unchanged, still-empty directory. A changed identity or any user-created content stops rollback.

`POST /api/projects/constraints/audits` accepts only a currently authorized project-directory `selectionId` and performs a read-only inventory. It classifies package files, project-owned AI entries, supported client configuration, nested `AGENTS.md`, unknown extras, managed-block changes, invalid UTF-8, case conflicts, links, and configured resource limits. The versioned response contains opaque audit/root IDs, relative paths, hashes, package digest, expiry, coverage boundaries, limits, and structured issue codes; it never returns an absolute path or file body. `GET /api/projects/constraints/audits/:auditId` retrieves the bounded in-memory result until expiry. Parent scope, Git tracking, ACL/hard-link metadata, and complete Windows reparse-point verification remain explicitly uncollected or partial in this read-only phase.

`POST /api/projects/constraints/install` accepts only a currently authorized project-directory `selectionId`. It verifies the bundled Runtime-MD file set and every SHA-256 before writing, then installs the complete `.ai-engineering/` tree and supported root AI entries without replacing the project's `README.md`. Existing `.ai-engineering/` files must be byte-identical; any differing body, symbolic link, invalid UTF-8 entry, damaged manifest, resource-limit violation, or concurrent target change stops the whole preflight. Existing root AI entries retain their content and receive one versioned EmbedKit route block. The response contains a package digest, counts, installation time, and a short-lived rollback operation ID, but no absolute path or file content.

`DELETE /api/projects/constraints/installations/:operationId` reverses only files changed by that installation. Before rollback it verifies every installed SHA-256; if a user or another process changed any installed file, rollback stops instead of overwriting the newer content. Newly created directories are removed only when empty. At most 128 package files, 256 KiB per file, 4 MiB total, and 32 pending rollback operations are accepted; rollback records expire after 15 minutes.

`POST /api/build/jobs/:jobId/artifacts/:index/select` authorizes one artifact already discovered by that build job. The Agent rejects unknown indexes, artifacts outside the resolved build directory, missing files, and files whose size or modification time changed after discovery. A successful request returns the same short-lived file token used by the independent analysis tools; it never accepts a browser-supplied path.

`POST /api/build/jobs/:jobId/artifacts/:index/hash` computes SHA-256 inside the Agent with 256 KiB streaming reads. It uses the same directory and metadata checks before reading, checks the file again afterward, applies the selected-file size limit, and allows at most two concurrent hash jobs. File content is not returned to the browser.

`GET /api/elf/analyze/:selectionId` analyzes an authorized ELF/AXF/OUT without invoking a compiler or loading the entire file. The built-in bounded parser supports ELF32/ELF64 and both byte orders, and returns architecture, entry address, program segments, sections, parsed symbol metadata, a bounded symbol preview, DWARF section evidence, and explicit degradation warnings. Full symbol data stays in a bounded 15-minute in-memory analysis cache instead of being sent to the browser.

`GET /api/elf/analyses/:analysisId/lookup?address=0x...` resolves a PC/LR or other address to an exact symbol, containing symbol, same-section nearest symbol, or section-only evidence. Arm Thumb bit normalization is reported explicitly. Bounded DWARF v2-v5 `.debug_line` programs can add a real source file, line, and column. DWARF v5 inline, `.debug_line_str`, and `.debug_str` paths are supported for common forms. GNU `.zdebug_*` and ELF `SHF_COMPRESSED` zlib sections are decoded with compressed and decompressed size limits. Unknown forms, missing companion strings, malformed units, and unsupported compression degrade explicitly and never manufacture source locations.
