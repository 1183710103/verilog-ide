# Verilog IDE

[简体中文](README.md) · English

<img width="2560" height="1344" alt="Verilog IDE workbench" src="https://github.com/user-attachments/assets/7774a997-2078-446f-b011-c9329b8773a5" />

Verilog IDE is a desktop Verilog and SystemVerilog workbench built with Electron, Monaco, Yosys, and slang. It includes a four-state netlist simulator and a ready-to-synthesize counter and tri-state bus example.

See the [English changelog](CHANGELOG.en.md) or [Simplified Chinese changelog](CHANGELOG.md) for version history.

## Getting started

1. Extract the archive for your system. Run `Verilog IDE.exe` on Windows or `./verilog-ide` on Linux x64. Choose **English** or **简体中文** in the title bar. The workbench updates immediately and remembers the choice. Monaco’s built-in menus and Command Palette use the selected language the next time you launch the app.
2. Use the editor toolbar to create, open, or save HDL files. The top-bar **Simulator** dropdown chooses **Built-in**, **Icarus Verilog** or **Vivado xsim**; clicking **Synthesize** runs the selected simulator and keeps the RTL/gate schematic and waveform in the same split workspace (external simulators also display their VCD waveform in the built-in waveform panel). With the built-in simulator, detected testbench files (file or module names containing `tb`/`testbench`, or testbench statements such as `$finish`/`$dumpvars`) are excluded automatically, shown as auto-excluded in the file tree, and included again when switching to an external simulator. **Open folder** recursively loads HDL files from a folder and ignores hidden directories and `node_modules`. **Synthesize** opens a full-height editor on the left, with the schematic and inspector above the waveforms on the right. Click the left divider arrow to hide the editor or the right arrow to maximize it. Click the edge arrow to restore the split. Timing controls in the title bar slide in and out with the schematic. Drag the dividers to resize panels. Switching views or synthesizing again preserves the editor split ratio for the session. Live lint and synthesis use the current editor contents, including unsaved edits.
3. The default template is **RTL · Signal debugging**. Switch between **Gate-level** and **RTL** on the schematic toolbar to rebuild with the current sources and the last saved template for that level.
4. **Signals** groups signals by module instance. Only the top level starts expanded. Click an instance to toggle it. Search reveals matching paths and clearing the search restores the previous expansion state. Hover over a signal name for its full path. Hover over a wire to highlight its route. Click to pin the highlight while panning or zooming. Click another wire to switch, or click a component or blank space to clear the pin. Click a signal in the **Signals** list or right-click a schematic wire to add it to the waveform watch list. Click **×** to remove a watch, or click the radix chip to change its display. Radix choices are shared across the schematic, signal list, and waveforms. Click a submodule to enter its scope.
5. Click a single-bit input in the schematic to toggle it. Right-click to set `X`, `Z`, or a bus value in binary, hexadecimal, unsigned decimal, or signed two’s-complement decimal. Schematic edits take effect at the cursor and last until the next edit or the end of simulation.
6. While paused, edit an input in the waveform to cover the current cycle, a single time step, or the rest of the run. The previous stimulus resumes after a temporary override. Editing past stimulus moves the cursor back to the first affected point. Scheduling a future edit preserves the current cursor.
7. Click the waveform ruler to set the cursor. Major ticks are divided into ten equal parts. Drag either end of the time window to resize it, or drag the highlighted window to pan. Enable **Follow cursor** to keep the cursor in view. In the schematic, scroll to zoom around the pointer, drag to pan, and use the fit button to show the whole diagram.

### Project and file management

- After **Open folder**, a project file tree appears beside the editor. Each HDL file has a checkbox that controls whether it participates in live lint and synthesis. Excluded files remain editable but are not passed to slang or Yosys.
- The tree toolbar creates files and folders, renames and deletes entries using paths relative to the project root.
- Each project root can store `.verilog-ide.json` with excluded files, the active file, synthesis and lint settings, simulation timing and watched signals. Reopening the folder restores this state. A folder without a configuration starts with the global template and lint preferences and an empty top module.
- The **File** menu lists recent files and projects, and the previous session is restored on the next launch. Files changed externally reload when clean; dirty tabs show a warning instead.
- Drag HDL files or folders into the window, or pass files and folders on the command line. Closing the window warns about unsaved files.
- Use the title-bar **File** menu for new, open, open folder, save, save as and light / dark theme. Shortcuts: `Ctrl+O`, `Ctrl+Shift+O`, `Ctrl+N`, `Ctrl+S`, `Ctrl+Shift+S` and `Ctrl+W`.

## Editing and navigation

- `Ctrl+P` quickly opens a file, `Ctrl+Shift+F` searches the open files, and `F12` jumps to the module definition under the cursor. Clicking a search result jumps to its line and column.
- The editor header shows the current file and module. Definition jumps, diagnostic navigation and project search all restore editor positions.
- Verilog/SystemVerilog formatting is available with `Shift+Alt+F` or **Format Document** in the editor context menu. It indents modules, `begin/end`, `case`, `generate`, functions and tasks, aligns port lists and continuation parentheses, and preserves comments, strings, preprocessor directives and Windows CRLF line endings.
- Context-aware completion suggests Verilog/SystemVerilog keywords, common system tasks and functions (`$display`, `$clog2`, `$readmemh`, ...), compiler directives, modules, ports, signals, parameters, enum members, functions and tasks. Templates are available for `module`, `always_ff`, `always_comb`, `case`, `generate`, `testbench` and more. `$` and `` ` `` trigger the relevant groups.
- Hover over keywords, system tasks or declarations for descriptions and signatures; signature help appears inside system task argument lists.
- The log panel supports filtering and exporting the current log. The waveform toolbar exports all design signals over the simulation duration as a VCD file.

## External tools: behavioral simulation, Vivado timing and netlist export

Configure local tool directories under **Synthesis & lint settings** → **Paths and parameters** → **External tools**. Windows and Linux use the same UI; the app automatically uses `.exe` or `.bat` suffixes on Windows.

- **Icarus Verilog bin directory**: contains `iverilog` and `vvp` (`iverilog.exe`, `vvp.exe` on Windows). Used for behavioral SystemVerilog testbench simulation. Leave empty to search `PATH`.
- **Vivado bin directory**: contains `vivado`, `xvlog`, `xelab` and `xsim` (`.bat` files on Windows). Used for behavioral xsim simulation and for Vivado synthesis, implementation, utilization and timing reports. Leave empty to search `PATH`. The Vivado Tcl flow supports Vivado 2018 and newer: it does not use `read_verilog -include_dirs` (removed in 2026); include directories and defines are set through fileset properties, and when Vivado 2018 non-project mode has no in-memory fileset the script creates one with `create_project -in_memory`.
- **Vivado part**: for example `xc7a35tcpg236-1`. The part fields in settings and the Vivado synthesis dialog provide a candidate list of common Artix-7, Spartan-7, Kintex-7, Zynq-7000, Virtex-7 and UltraScale / UltraScale+ parts, while still accepting a custom part number.
- **External simulation top (testbench)**: testbench top module for Icarus / Vivado behavioral simulation. Leave empty for automatic detection from the module instantiation graph: uninstantiated roots are found, the design top is chosen among non-testbench roots, and the testbench top prefers a root named `tb`/`testbench` or containing `$finish`/`$dumpvars`/`$display` or instantiating the design top. Leaving the synthesis top module empty also uses this detected design top (the placeholder shows the detected name). The top selector in the right-side **Debug** panel and **Run testbench simulation** dialog is a dropdown grouped into **Testbench modules / Design modules**, containing every open module with the detected top selected automatically; you can also choose another module manually. The built-in simulator ignores this field and automatically excludes testbench files from synthesis and lint.
- **SDC constraint file**: used by Vivado synthesis and implementation. The flow still runs when empty, but timing is reported as unconstrained.
- Click **Validate tools** to run each tool's version command and show its resolved path, version or failure reason: bundled Yosys and Slang, Icarus `iverilog`/`vvp`, and Vivado `vivado`/`xvlog`/`xelab`/`xsim`. Validation uses the directories currently typed in the dialog without requiring a save first; Windows automatically checks for `.exe` / `.bat` files.

From the **File** menu:

- **Run testbench simulation...**: choose Icarus Verilog or Vivado xsim, enter the testbench top, plusargs and timeout. The job can be cancelled. On success the dialog closes automatically and the workbench enters split view with the testbench VCD waveform in the built-in waveform viewer (drag/zoom the time window, click the timeline and inspect signal values). If the testbench has no `$dumpfile`/`$dumpvars`, they are added only to a temporary workspace copy without modifying source files; an existing `$dumpfile` name is used when present. If no VCD is produced, the text output log remains available.
- **Open VCD waveform...**: open an existing `.vcd` file directly in the built-in waveform viewer.
- **Vivado synthesis and timing report...**: runs synthesis, place and route, displays utilization (LUTs, registers, BRAM, DSP) and timing summary (WNS, TNS, WHS, THS, Fmax estimated from the SDC clock period), and can save the Vivado netlist.
- **Export netlist (Verilog) / (JSON)**: reruns synthesis with the current settings and saves the gate-level netlist.
- While synthesis is running, the title-bar **Synthesize** button becomes **Cancel** and aborts the Yosys job; Icarus, xsim and Vivado jobs can also be cancelled.
- Diagnostics with fixes show a lightbulb / **Quick Fix** context action, including inserting a missing semicolon, appending `endmodule`, adding a `default` case item, adding a `timescale` directive and declaring an undeclared identifier as `logic`.
- **Open netlist and display...** imports a generated Verilog netlist (for example Vivado `write_verilog` output), converts it with the bundled Yosys and automatically generated Xilinx primitive blackbox stubs, and shows it in the built-in schematic. **Show in built-in schematic** in the Vivado dialog displays the freshly generated netlist directly. Common LUT1-LUT6, MUXF7/F8, CARRY4, FDRE/FDCE/FDPE/FDSE and BUFG/IBUF/OBUF primitives also run in the built-in simulator; complex DSP/BRAM primitives are visible in the schematic but need the Vivado simulator for behavioral simulation.
- **Editor source breakpoints**: click the left gutter beside a line to toggle a breakpoint (red dot), or press `F9` to toggle the breakpoint on the cursor line. Breakpoints appear in the right-side **Debug** panel and survive switching tabs; adding or removing one while a debug session is active updates xsim immediately. Breakpoints belong to their open file and are removed when that file is closed.
- **Integrated right-side debug panel**: use **Vivado breakpoint debug...** in the File menu or select the **Debug** inspector tab — no separate window opens. The panel provides the testbench top, run slice, run/pause, step, restart, stop, current simulation time, live watched-value table, breakpoint list with conditional breakpoints and the xsim output log. The session uses `xvlog -sv`, `xelab -debug typical` and interactive `xsim <snapshot>`; Windows invokes `.bat` files through `cmd.exe` and forwards standard input/output.
- **Live values on editor hover**: while a debug session is active, hovering a variable name in the editor queries xsim `get_value` and shows its current value and resolved hierarchy path. Without an active debug session, hovering a variable shows the current waveform-cursor value from the built-in or external simulation.
- **Live debug waveform and breakpoint jump**: when a debug session starts, direct signals in the testbench top scope are added to the watch list automatically (one invalid path no longer fails the batch read); after every run slice, pause, step, restart or breakpoint hit, the bottom waveform panel updates incrementally from the watched signals and current simulation time so debug progress is visible as a waveform. When a breakpoint is hit, the source file and line reported by xsim are parsed, the editor switches to that file and scrolls/focuses the breakpoint line. Add full paths such as `/tb/dut/q` manually for signals outside the top scope.
- **Live simulation values**: when a debug session starts, the workbench loads xsim observable object names into the signal-path suggestions. Add watched signal paths and the value table refreshes automatically after each run time slice, pause, step, restart or breakpoint hit. The Run button becomes Pause during continuous time-sliced execution, matching the live value workflow of Digital IDE.
- Signal names in both the right-side **Signals** list and the bottom waveform watch list use concise short names (the leaf segment such as `clk`, `count` or `state`), with the full hierarchical path in the tooltip. The Signals list follows the active simulator: the built-in simulator shows synthesized design signals; after Icarus / Vivado simulation it shows a nested testbench signal tree from the VCD (root `VCD · <file>`, then module hierarchy), containing only real simulation signals with short row names and full paths on hover. Schematic design signals still receive matching VCD values by hierarchical suffix. RTL/gate schematics are generated by the bundled Yosys flow (`read_slang` + `write_json`); Vivado is used for xsim simulation and implementation/timing reports.

## Windows notes

- The workbench handles native Windows paths for the file tree, recent projects, project configuration, VCD export and external-change detection. Backslashes can be typed in relative-path dialogs; project configuration stores portable paths.
- Use `Ctrl` shortcuts on Windows (`Ctrl+O`, `Ctrl+S`, `Ctrl+P`, `Ctrl+Shift+F`); formatting is `Shift+Alt+F`.
- `.verilog-ide.json` in the project root stores project-level excluded files and settings and can be committed with the project. Removing it does not modify HDL sources.
- Exported VCD names are sanitized for Windows and preserve the source file's CRLF or LF line endings.

## Synthesis templates and Yosys scripts

Open the arrow next to **Synthesize** and select **Synthesis & commands**. Choose a template and adjust hierarchy, internal probes and RTL optimization or ABC mapping. The editor below shows the full Yosys script.

| Template | Default behavior |
| --- | --- |
| RTL · Signal debugging | Preserve hierarchy and probes. Run `memory_map` and `opt -keepdc` for source-level debugging. |
| RTL · Full optimization | Use `opt -full` to simplify expressions and multiplexers while retaining RTL operators. |
| Gate · Standard synthesis | Run `synth -noabc -nofsm` with optional ABC mapping and probe preservation. |
| Gate · Area | Try sharing operators with `share -aggressive`. This can increase logic depth. |
| Gate · Timing | Balance and rewrite logic with ABC's `balance`, `rewrite` and `refactor`. |
| Gate · Arithmetic | Use `wreduce`, `alumacc`, `maccmap` and `techmap` for multi-input sums and multiply-adds. |

Edit or reorder commands directly. Manual edits disable switches that would overwrite the script. **Restore template** resets the selected template's switches and script. Switch back to a template while the dialog is open to recover its draft. **Save** applies the current template and shared settings for this session. Click **Synthesize** to run. **Cancel** or Esc discards unsaved edits.

- `read_slang -F inputs.f` reads the HDL standard, top, hierarchy flag, include paths, macros and parameters. Inspect the executed script and arguments in **Diagnostics & logs** → **Log**.
- Keep `write_json source.json` and `write_json design.json` in order, each on its own line exactly once. The first captures source signals and memories. The second exports the netlist for display and simulation. When applying memory images, the IDE updates and reloads the first snapshot before running the remaining commands.
- Timing and Arithmetic run `ltp -noff` before and after ABC by default. Search the log for `Longest topological path` to compare logic depth. Physical delay also depends on devices, loads and routing.

### Live lint

Open the arrow next to **Synthesize**, then choose **Lint**. Live lint starts with **Full hierarchy** and **Strict** enabled. Saving reruns lint on the current sources and stores the lint preferences locally. Cancel or press Esc to discard edits. These settings do not alter synthesis commands.

- **Full hierarchy** uses the selected top and parameter overrides to elaborate instances, generate blocks and connections. Use it to check ports, drivers and latches. For unresolved modules, open the dependencies and check include paths and macros under **Paths and parameters**.
- **Quick lint** passes `--lint-only`, skipping full elaboration and top-level parameter overrides. It can improve responsiveness on large designs and work with incomplete sources. Some instance, parameter and control flow issues may be missed. Both modes use the selected language standard, include paths and macros.
- **slang defaults** preserves native severities. **Strict** adds 56 checks covering widths, operand types, signedness, unsigned arithmetic shifts, implicit nets, empty inputs, unused or undriven signals and case coverage. **All warnings** uses `-Weverything`. Individual checks still follow slang semantics. For example, different widths alone may not trigger an equality comparison warning.
- **Custom** supports 250 options. Filter by category or search by ID, option or description. Changing a rule copies the other levels from the active preset. Choose Ignore, Warning or Error. Try `W013` for an unsigned arithmetic right shift. Some rules start at Error and can be demoted. Save to confirm a reset.
- **Additional slang arguments** are space-separated and applied last. For example, `-Wno-unused-port --error-limit 50` overrides the preset for unused ports. Supported arguments include the listed warnings, groups and common analysis options such as `--ignore-unknown-modules`, `--single-unit` and `--max-case-analysis-steps`. Extra input files, output paths and alternative job types are excluded.

The Simplified Chinese interface localizes the Problems list and editor markers. Hover over a row for its original message. The raw log stays unchanged. Language changes refresh existing diagnostics. Rules follow the [slang 12.1.0 definitions](https://github.com/MikePopoloski/slang/blob/42710c788/scripts/diagnostics.txt) and [baseline severities](https://github.com/MikePopoloski/slang/blob/42710c788/source/driver/CompatSettings.cpp). Unknown diagnostics retain the original text.

### External memory initialization

Save the HDL source first. Place `rv32i_test.hex` beside `ROM.v` and use `initial $readmemh("rv32i_test.hex", mem);`. You can also use `initial $readmemb("../data/boot.bin", mem);`. Relative string literals resolve from the directory of the source containing the call. Absolute paths are also supported. On Windows, use forward slashes for literal paths such as `$readmemh("数据/程序.hex", mem);`. Use ASCII absolute paths for filenames supplied through macros or parameters. Synthesize again after editing a data file.

### Memory editor

After synthesis, select **Memory** and open an instance, or right-click a submodule to locate its memories. The floating window follows the simulation cursor. Addresses are hexadecimal. Choose word or byte addressing, or RISC-V aliases for a zero-based array of 32 words.

- In **Simulation**, double-click or press Enter to pause and deposit a word. Ordinary events at this tick settle first. A deposit updates the underlying registers and outputs, cancels older pending outputs for those registers, and propagates through the circuit with normal delays. Later clock edges can overwrite it. Editing the same address at the same tick replaces that deposit. Rewinding replays the history. Use **Deposits** to locate or remove entries. Changing the time step clears stimuli and deposits.
- In **Initial**, stage edits and click **Apply & synthesize** to rebuild all staged memories together. Success restarts simulation at zero and clears deposits. Changes are session-only. Ordinary synthesis reads the original sources. Export to keep data. The editor never automatically rewrites HDL or initialization files.
- Navigate with arrow keys, extend with Shift or drag, select all with Ctrl+A, copy with Ctrl+C and paste with Ctrl+V. Fill a range with zero or another value. An invalid or read-only target rejects the entire batch. Undo and redo cover up to 50 actions.
- Check banks with matching depth and starting index, least significant first, then select **Combine**. Byte addresses advance by the combined word size rounded up to whole bytes. Address indicators require traceable address and enable signals. Write enable does not imply a committed write.
- Import starts at the selection and preserves untouched words. Multiple selected words bound the import and export range. With one cell selected, export saves the entire memory. Text and CSV use the display radix. HEX and BIN TXT use fixed radices. Text accepts whitespace, commas, comments and hexadecimal word addresses prefixed by `@`. Raw files use whole bytes per word, little or big endian. Use BIN TXT to preserve mixed X/Z bits.

Only named memories retained by the frontend and matched to instances are listed. Deposits require complete independent clocked storage. ROM, shared bits, constants and uncertain mappings are read-only during simulation. Unavailable words show `—`. Initial images cannot target one instance of a shared module definition.

## Schematics and simulation

- Schematics use ANSI/IEEE 91-style logic gates, clock-marked registers, trapezoidal multiplexers, and orthogonal routing. Dots mark connected branches. Inputs and clocks are arranged on the left and outputs on the right. Dense gate-level diagrams can split a layer into multiple columns.
- RTL `$tribuf` and gate-level `$_TBUF_` share the same symbol size. Hover over a shortened multiplexer label or a tri-state buffer’s constant pin label to see the full assignment.
- Bus borders frame a center line colored by logic state. The **Colors** dialog includes port and component styles, bus borders, the critical path, and the canvas background. Color choices are saved.
- Bus joiners and splitters show declared bit ranges, such as `src[3:2]`. Unnamed signals use instance, port, and bit selection, such as `$procmux$50.B[14:0]`. For example, `32×sel[0]` repeats one bit 32 times and `32'b0` represents 32 zeros. Hover over a branch to see its mapping, or over a wire or port to see its width, value, and radix.
- **Critical path** highlights the longest propagation path in the design. Submodule inputs inherit per-bit arrival times from the parent. Opening an instance highlights only the portion of the top-level path inside it and keeps the same total delay. Hover over the total delay to see the path order. A path runs from an input or storage output to an output or a storage data or synchronous control input. The estimate sums component delays, including the starting storage element’s output delay, and excludes wire and setup delays. Latches are timing boundaries. If combinational feedback reaches an endpoint, the schematic shows a message.
- The default time step is 50 ps, the clock period is 1 ns, and the end time is 100 ns. The clock period must be a positive even multiple of the time step. The end time supports up to 100,000 steps, and playback ranges from 1 to 100 ns/s with a default of 10 ns/s. Valid timing edits apply after a short pause, on Enter, or on blur. Changing the time step resets input stimuli.
- Inputs start low, external bidirectional drivers start in high impedance, and recognized clocks start low. The main clock period controls cycle stepping and cycle-length waveform edits. Recognized clocks can have individual periods.
- Component delays are enabled by default. Adjust them by component type, set all to zero, or restore the defaults in **Components**. Delay edits preserve stimuli and recompute from zero. Relative defaults are measured in time steps, from 1 for inverters and NAND gates through 8 for multiplication and 12 for division. Actual delays depend on mapping, width, load, and routing. The simulator uses inertial delay, which can filter pulses shorter than a component’s delay.
- Simulation uses the synthesized RTL or gate-level netlist. It supports common combinational, arithmetic, tri-state, multiplexer, register, latch, and mapped logic cells. It reports unsupported custom or black-box components. Synthesis may remove signals or change behavior involving unknown values.
- Press `F11` to toggle full screen. Use `Ctrl++` (or `Ctrl+=`), `Ctrl+-`, and `Ctrl+0` to zoom the workbench or restore its default zoom.

## Build and test

Windows and Linux packages bundle the synthesis and lint tools. Linux requires a graphical session and Electron’s system graphics libraries.

For development, use Node.js 22 or later and an [OSS CAD Suite](https://github.com/YosysHQ/oss-cad-suite-build/releases) build with Yosys and `read_slang`, standalone slang, and ABC. Add the tools to `PATH` or set `VERILOG_IDE_TOOLCHAIN` to the suite directory.

```sh
npm ci
npm run typecheck
npm test
npm start
```

Run `npm run build` and then `node_modules/.bin/electron test/electron-smoke.cjs` for desktop integration tests covering the editor, live lint, synthesis, simulation controls, language switching, and narrow layouts.

## Packaging and release notes

Add a matching `## v<version>` section to `CHANGELOG.md` and `CHANGELOG.en.md` for each release. Packaging uses the version in `package.json` to include bilingual notes as `CHANGELOG.md` at the root of each archive. Run `npm run release:notes` to generate the bilingual `release/Verilog-IDE-<version>-更新日志.md` file for the GitHub Release body.

Packaging verifies the Electron ZIP and writes the archives to `release/`. It uses the system `tar.exe` on Windows and `unzip`, `tar`, and `curl` on Linux when the Electron ZIP is unavailable locally. Building the Windows archive on Linux also requires `zip` and the Windows x64 toolchain.

```powershell
npm run package -- --platform win32 --toolchain C:/HDLTools
```

```sh
npm run package -- --platform linux --toolchain /opt/oss-cad-suite
```

To build a Linux archive on Windows, pass the Linux toolchain tarball.

```powershell
npm run package -- --platform linux --toolchain-archive runtime/oss-cad-suite-linux-x64.tgz
```

## Automated releases

1. Start from current `main`. Run `npm version patch --no-git-tag-version` (or use `minor` or `major`), update both changelogs, run `node scripts/publish.mjs --check`, `npm run typecheck` and `npm test`, then commit.
2. Run these commands on the release commit. Pushing a stable version tag triggers public release. Branch pushes alone do not publish.

   ```sh
   tag="v$(node -p "require('./package.json').version")"
   git tag -a "$tag" -m "Verilog IDE $tag"
   git push --atomic origin HEAD:main "refs/tags/$tag"
   ```

3. Follow [Actions → Release](https://github.com/SaraFanzee/Verilog-IDE/actions/workflows/release.yml). The workflow validates the version and bilingual notes, packages both x64 targets with SHA-256 verified HDL tools, runs tests and checks both archives. It uses the built-in GitHub token to upload to a draft and verifies GitHub's digests for both archives, the notes and the checksum manifest before publishing.

**Dry runs and retries** — Select **Run workflow** to build and verify packages without publishing. Artifacts are retained for seven days. Use **Re-run failed jobs** on the original run to reuse the build and skip verified uploads. After artifacts expire, use **Re-run all jobs**. The workflow leaves published releases and manual drafts untouched. Update the baseline version and both checksums in `scripts/ci-package.sh` only when changing the HDL tools.
