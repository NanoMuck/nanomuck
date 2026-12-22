#!/usr/bin/env bash
set -euo pipefail

# Runs an unmodified EDA GUI on a private X display. The HTML5 VNC client is
# served only on loopback; the desktop IDE embeds that local session.
tool="${1:?tool}"
input="${2:-}"
display_number="${3:?display number}"
vnc_port="${4:?VNC port}"
web_port="${5:?web port}"
session_id="${6:?session id}"
scl="${7:-}"
top="${8:-}"
focus="${9:-}"
probe_script="${10:-}"
selected_pdk="${11:-}"
# The process kit: its folder, then the file this tool starts with (Magic's or Xschem's start-up
# file, KLayout's technology, Yosys's timing file) and KLayout's layer names. The service picks
# them for the node of the project; this script never chooses a node.
pdk_root="${12:?process kit folder}"
kit_file="${13:-}"
kit_layers="${14:-}"
# The program to start when it is not the runtime's own of that name (only for Magic).
tool_program="${15:-$tool}"
if [[ -n "$probe_script" ]]; then probe_script="$(realpath "$probe_script")"; fi
for kit_path in "$kit_file" "$kit_layers"; do
  if [[ -n "$kit_path" && ! -f "$kit_path" ]]; then
    echo "The process kit${selected_pdk:+ $selected_pdk} is missing $kit_path" >&2
    exit 2
  fi
done
# No tool may read a file name as an option.
if [[ "$input" == -* ]]; then input="./$input"; fi
pid_file="/tmp/nanomuck-embedded-$session_id.pid"
password_file="/tmp/nanomuck-embedded-$session_id.pass"

xvfb_pid=""
vnc_pid=""
web_pid=""
tool_pid=""
cleanup() {
  for pid in "$tool_pid" "$web_pid" "$vnc_pid" "$xvfb_pid"; do
    if [[ -n "$pid" ]]; then kill "$pid" 2>/dev/null || true; fi
  done
  rm -f -- "$pid_file" "$password_file"
  if [[ -n "${schematic_prefix:-}" ]]; then rm -f -- "$schematic_prefix.dot"; fi
}
trap cleanup EXIT INT TERM
printf '%s\n' "$$" > "$pid_file"

Xvfb ":$display_number" -screen 0 1600x1000x24 -nolisten tcp &
xvfb_pid=$!
sleep 0.6
if ! kill -0 "$xvfb_pid" 2>/dev/null; then
  echo "Native display failed to start. Check the Xvfb error above and retry." >&2
  exit 2
fi
password="$(openssl rand -hex 12)"
x11vnc -storepasswd "$password" "$password_file" >/dev/null
chmod 600 "$password_file"
unset WAYLAND_DISPLAY XDG_SESSION_TYPE
x11vnc -display ":$display_number" -rfbport "$vnc_port" -localhost -forever -shared -rfbauth "$password_file" -desktop NanoMuck -quiet &
vnc_pid=$!
websockify --web=/usr/share/novnc "127.0.0.1:$web_port" "127.0.0.1:$vnc_port" &
web_pid=$!
printf 'SB_EMBED_PASSWORD=%s\n' "$password"
export DISPLAY=":$display_number"
export PDK_ROOT="$pdk_root"
if [[ -n "$selected_pdk" ]]; then export PDK="$selected_pdk"; else unset PDK; fi
# KLAYOUT_PATH also runs the kit's own start-up macros. Only those of SKY130 were tried here; the
# other kits get their technology and layer names from the two files alone.
if [[ "$selected_pdk" == "sky130A" ]]; then
  export KLAYOUT_PATH="$pdk_root/$selected_pdk/libs.tech/klayout"
else
  unset KLAYOUT_PATH
fi
export QT_QPA_PLATFORM=xcb

case "$tool" in
  gtkwave)
    GDK_BACKEND=x11 gtkwave --rcvar 'initial_window_x 1570' --rcvar 'initial_window_y 940' "$input" &
    ;;
  klayout)
    klayout_args=(-e)
    if [[ -n "$kit_file" && -n "$kit_layers" ]]; then
      klayout_args+=(-nn "$kit_file" -l "$kit_layers")
    fi
    if [[ -n "$probe_script" ]]; then
      # The startup macro opens the layout, loads the DRC markers and zooms to the finding.
      klayout "${klayout_args[@]}" -rm "$probe_script" &
    elif [[ -n "$input" ]]; then
      klayout "${klayout_args[@]}" "$input" &
    else
      klayout "${klayout_args[@]}" &
    fi
    ;;
  magic)
    if [[ -z "$kit_file" ]]; then
      echo "Magic needs the start-up file of a process kit" >&2
      exit 2
    fi
    if [[ -n "$input" ]]; then "$tool_program" -rcfile "$kit_file" "$input" ${probe_script:+"$probe_script"} &
    else "$tool_program" -rcfile "$kit_file" ${probe_script:+"$probe_script"} & fi
    ;;
  xschem)
    xschem_args=(--pipe)
    if [[ -n "$kit_file" ]]; then xschem_args+=(--rcfile "$kit_file"); fi
    if [[ -n "$probe_script" ]]; then xschem_args+=(--script "$probe_script"); fi
    if [[ -n "$input" ]]; then xschem "${xschem_args[@]}" "$input" &
    else xschem "${xschem_args[@]}" & fi
    ;;
  openroad)
    if [[ -n "$input" ]]; then openroad -gui -db "$input" ${probe_script:+"$probe_script"} & else openroad -gui & fi
    ;;
  yosys)
    if [[ -z "$input" || -z "$scl" || -z "$top" ]]; then
      echo "Yosys native view needs a mapped netlist, cell library, and top module" >&2
      exit 2
    fi
    if [[ -z "$kit_file" ]]; then
      echo "No typical-corner Liberty file found for $scl" >&2
      exit 2
    fi
    # Yosys reads the line below as commands: a quote or a line break would end the file name.
    if [[ "$kit_file$input" == *[\"$'\n']* ]]; then
      echo "Yosys cannot open a path with a quote or a line break in it" >&2
      exit 2
    fi
    schematic_prefix="/tmp/nanomuck-yosys-$session_id"
    selection="$top"
    if [[ -n "$focus" ]]; then selection="$top/$focus %x3"; fi
    yosys_commands="read_liberty -lib \"$kit_file\"; read_verilog \"$input\"; hierarchy -top $top; show -format dot -viewer none -prefix $schematic_prefix $selection"
    yosys -Q -p "$yosys_commands"
    GDK_BACKEND=x11 xdot "$schematic_prefix.dot" &
    ;;
  *) echo "Unsupported embedded tool: $tool" >&2; exit 2 ;;
esac
tool_pid=$!

# A plain Xvfb display has no window manager. Enlarge the real native window
# so noVNC's local scaling fills the IDE pane, without changing its contents.
for _ in {1..80}; do
  if ! kill -0 "$tool_pid" 2>/dev/null; then break; fi
  if [[ "$tool" == magic ]]; then
    window_id="$(xdotool search --onlyvisible --name '^layout[0-9]+$' 2>/dev/null | head -n 1 || true)"
  elif [[ "$tool" == xschem ]]; then
    window_id="$(xdotool search --onlyvisible --name '^xschem - ' 2>/dev/null | head -n 1 || true)"
  elif [[ "$tool" == yosys ]]; then
    window_id="$(xdotool search --onlyvisible --name ' - Dot Viewer$' 2>/dev/null | head -n 1 || true)"
  else
    window_id="$(xdotool search --onlyvisible --class "$tool" 2>/dev/null | head -n 1 || true)"
  fi
  if [[ -n "$window_id" ]]; then
    xdotool windowsize "$window_id" 1570 940 windowmove "$window_id" 0 0 || true
    printf 'SB_EMBED_READY\n'
    break
  fi
  sleep 0.5
done
wait "$tool_pid"
