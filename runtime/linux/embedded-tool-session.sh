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
# The program to start when it is not the runtime's own of that name.
tool_program="${15:-$tool}"
# The size of the private screen, and of the tool's main window on it.
width="${16:-1600}"
height="${17:-1000}"
window_width="${18:-1570}"
window_height="${19:-940}"
# Magic only: the folder of the drawing, where it runs, and its start-up file for that.
start_folder="${20:-}"
start_file="${21:-}"
for size in "$width" "$height" "$window_width" "$window_height"; do
  if [[ ! "$size" =~ ^[0-9]{3,4}$ ]]; then
    echo "The size of the tool's screen is not a number of 3 or 4 digits: $size" >&2
    exit 2
  fi
done
# Most windows carry the name of their program. Other signs than letters fit any sign in it.
window_class="$tool|$(basename -- "$tool_program" | tr -c 'A-Za-z0-9\n' .)"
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

Xvfb ":$display_number" -screen 0 "${width}x${height}x24" -nolisten tcp &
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
    GDK_BACKEND=x11 "$tool_program" --rcvar "initial_window_x $window_width" \
      --rcvar "initial_window_y $window_height" "$input" &
    ;;
  klayout)
    klayout_args=(-e)
    if [[ -n "$kit_file" && -n "$kit_layers" ]]; then
      klayout_args+=(-nn "$kit_file" -l "$kit_layers")
    fi
    # The startup macro switches all levels on.
    if [[ -n "$probe_script" ]]; then klayout_args+=(-rm "$probe_script"); fi
    if [[ -n "$focus" ]]; then
      # It also opens the layout, loads the DRC markers and zooms to the finding.
      "$tool_program" "${klayout_args[@]}" &
    elif [[ -n "$input" ]]; then
      "$tool_program" "${klayout_args[@]}" "$input" &
    else
      "$tool_program" "${klayout_args[@]}" &
    fi
    ;;
  magic)
    if [[ -z "$kit_file" ]]; then
      echo "Magic needs the start-up file of a process kit" >&2
      exit 2
    fi
    if [[ -n "$start_folder" ]]; then
      kit_file="$(realpath "$start_file")"
      cd -- "$start_folder"
      input="$(basename -- "$input")"
      if [[ "$input" == -* ]]; then input="./$input"; fi
    fi
    if [[ -n "$input" ]]; then "$tool_program" -rcfile "$kit_file" "$input" ${probe_script:+"$probe_script"} &
    else "$tool_program" -rcfile "$kit_file" ${probe_script:+"$probe_script"} & fi
    ;;
  xschem)
    xschem_args=(--pipe)
    if [[ -n "$kit_file" ]]; then xschem_args+=(--rcfile "$kit_file"); fi
    if [[ -n "$probe_script" ]]; then xschem_args+=(--script "$probe_script"); fi
    if [[ -n "$input" ]]; then "$tool_program" "${xschem_args[@]}" "$input" &
    else "$tool_program" "${xschem_args[@]}" & fi
    ;;
  openroad)
    if [[ -n "$input" ]]; then "$tool_program" -gui -db "$input" ${probe_script:+"$probe_script"} & else "$tool_program" -gui & fi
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
    "$tool_program" -Q -p "$yosys_commands"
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
    window_id="$(xdotool search --onlyvisible --class "$window_class" 2>/dev/null | head -n 1 || true)"
  fi
  if [[ -n "$window_id" ]]; then
    xdotool windowsize "$window_id" "$window_width" "$window_height" windowmove "$window_id" 0 0 || true
    printf 'SB_EMBED_READY\n'
    break
  fi
  sleep 0.5
done
wait "$tool_pid"
