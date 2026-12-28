import {
  SHARE_LINK_PATH,
  SPECTACLE_CAPTURE_MODES,
  SPECTACLE_RECORDING_MODES,
  type UploaderOptions,
  uploaderClientCatalog,
} from './catalog'

interface ScriptTarget {
  uploadUrl: URL
  token: string
}

const lines = (...parts: (string | false)[]) =>
  parts.filter((part) => part !== false).join('\n')

const indent = (text: string) =>
  text
    .split('\n')
    .map((line) => (line ? `  ${line}` : line))
    .join('\n')

function dependencyCheck(commands: string[]) {
  return `# Dependencies check
dependencies=(${commands.map((command) => `"${command}"`).join(' ')})

for cmd in "\${dependencies[@]}"; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "Error: Required command '$cmd' not found. Please install it first."
    exit 1
  fi
done`
}

function credentials({ token, uploadUrl }: ScriptTarget) {
  return `UPLOAD_TOKEN="${token}"
API_URL="${uploadUrl}"`
}

function createTempFile(template: string, comment = 'Create temp file') {
  return `# ${comment}
TEMP_FILE=$(mktemp ${template})
if [ ! -f "$TEMP_FILE" ]; then
  echo "Failed to create temporary file"
  exit 1
fi`
}

const requireCapture = `# Check if screenshot was captured
if [ ! -s "$TEMP_FILE" ]; then
  echo "No screenshot taken or file is empty"
  rm -f "$TEMP_FILE"
  exit 1
fi`

/**
 * Uploads `file` and leaves the share link in `$URL`, or exits with the
 * reason. curl's status is read before anything else runs.
 */
function upload({
  file,
  type,
  removeFile = false,
  notice,
}: {
  file: string
  type?: string
  /** Remove the uploaded file afterwards, whether or not the upload worked. */
  removeFile?: boolean
  notice?: 'Screenshot' | 'Recording'
}) {
  const failIf = (condition: string, body: string, notifyMsg: string) =>
    lines(
      `if [ ${condition} ]; then`,
      indent(body),
      notice !== undefined &&
        `  notify-send "${notice} Upload Failed" "${notifyMsg}"`,
      '  exit 1\nfi'
    )
  return lines(
    `RESPONSE=$(curl -s -X POST \\
  -H "Authorization: Bearer $UPLOAD_TOKEN" \\
  -F "file=@${file}${type ? `;type=${type}` : ''}" \\
  "$API_URL")
UPLOAD_STATUS=$?`,
    removeFile && `\n# Clean up temporary file\nrm -f "${file}"`,
    `\n# Check if curl command succeeded\n${failIf(
      '$UPLOAD_STATUS -ne 0',
      'echo "Upload failed: Network error or invalid URL"',
      'Network error or invalid URL'
    )}`,
    `\n# Parse the JSON response\nERROR=$(echo "$RESPONSE" | jq -r '.error // empty')\n\n${failIf(
      '! -z "$ERROR"',
      'echo "Upload failed: $ERROR"',
      'Error: $ERROR'
    )}`,
    `\n# Read the share link from the response\nURL=$(echo "$RESPONSE" | jq -r '.${SHARE_LINK_PATH} // empty')\n\n${failIf(
      '-z "$URL"',
      'echo "Upload failed: Could not extract URL from response"\necho "Debug info:"\necho "$RESPONSE"',
      'Error: Could not extract URL from response'
    )}`
  )
}

function shareLink(useWayland: boolean, notice: 'Screenshot' | 'Recording') {
  return `echo -n "$URL" | ${useWayland ? 'wl-copy' : 'xsel -ib'}
echo "${notice} uploaded successfully: $URL"
notify-send "${notice} Uploaded" "URL copied to clipboard: $URL"`
}

export function bashScript(target: ScriptTarget) {
  return `#!/bin/bash

# Flare Upload Script
# This script uploads files to your Flare instance.

# ===========================================
# Installation & Usage Instructions
# ===========================================
#
# 1. Make the script executable:
#    chmod +x /path/to/this/script.sh
#
# 2. Usage:
#    ./script.sh <file>
#
#    Examples:
#    ./script.sh image.png
#    ./script.sh document.pdf
#    ./script.sh ~/Downloads/screenshot.jpg
#
# The script will upload the file and copy the URL to your clipboard.
# ===========================================

# Check if a file was provided
if [ $# -eq 0 ]; then
  echo "Error: No file specified"
  echo "Usage: $0 <file>"
  exit 1
fi

# Check if the file exists
if [ ! -f "$1" ]; then
  echo "Error: File '$1' not found"
  exit 1
fi

${dependencyCheck(uploaderClientCatalog.bash.dependencies({}))}

# Environment setup
${credentials(target)}

# Detect mimetype
MIMETYPE=$(file --mime-type -b "$1")
if [ $? -ne 0 ]; then
  echo "Error: Failed to detect file mimetype"
  exit 1
fi

# Upload the file
echo "Uploading file..."
echo "Detected mimetype: $MIMETYPE"
${upload({ file: '$1', type: '$MIMETYPE' })}

# Try to copy to clipboard using various clipboard tools
copied=0
for clip in "wl-copy" "xsel -ib" "xclip -selection clipboard" "pbcopy"; do
  if command -v \${clip%% *} >/dev/null 2>&1; then
    echo -n "$URL" | $clip
    copied=1
    break
  fi
done
if [ "$copied" -eq 0 ]; then
  echo "Note: No clipboard tool found. Install wl-copy, xsel, xclip, or pbcopy for automatic clipboard copy."
fi

echo "File uploaded successfully!"
echo "URL: $URL"
echo "URL has been copied to clipboard (if a clipboard tool was available)"
exit 0`
}

const uploadScreenshot = upload({
  file: '$TEMP_FILE',
  type: 'image/png',
  removeFile: true,
  notice: 'Screenshot',
})

const header = (title: string, about: string, key: string) =>
  `# Flare Upload Script for ${title}
# ${about}
#
# 1. Make the script executable:
#    chmod +x /path/to/this/script.sh
#
# 2. Recommended: Add a keyboard shortcut that runs it (e.g., Ctrl+Shift+${key})
#
# GNOME:
#   Settings -> Keyboard -> View and Customize Shortcuts
#   -> Custom Shortcuts -> + -> Add the script
#
# KDE:
#   System Settings -> Shortcuts -> Custom Shortcuts
#   -> Edit -> New -> Global Shortcut -> Command/URL
#   -> Add the script path
#
# i3/Sway:
#   Add to your config (~/.config/i3/config or ~/.config/sway/config):
#   bindsym $mod+Shift+${key.toLowerCase()} exec /path/to/this/script.sh`

const spectacleArgs = (flag: string, includePointer: boolean) =>
  `${flag} -b -n -o "$TEMP_FILE"${includePointer ? ' -p' : ''}`

function screenshotScript({
  target,
  title,
  about,
  deps,
  env,
  tempPrefix,
  tool,
  captureCmd,
  useWayland,
}: {
  target: ScriptTarget
  title: string
  about: string
  deps: string[]
  env?: string | false
  tempPrefix: string
  tool: string
  captureCmd: string
  useWayland: boolean
}) {
  return `#!/bin/bash

${header(title, about, 'S')}

${dependencyCheck(deps)}

${lines('# Environment setup', env ?? false, credentials(target))}

${createTempFile(`/tmp/${tempPrefix}-XXXXXX.png`)}

# Capture screenshot with ${tool}
if ! ${captureCmd}; then
  echo "${tool} failed to capture screenshot"
  rm -f "$TEMP_FILE"
  exit 1
fi

${requireCapture}

# Upload the screenshot
echo "Uploading screenshot to $API_URL..."
${uploadScreenshot}

${shareLink(useWayland, 'Screenshot')}
exit 0`
}

export function flameshotScript(
  target: ScriptTarget,
  options: UploaderOptions<'flameshot'>
) {
  return screenshotScript({
    target,
    title: 'Flameshot',
    about:
      'This script captures a screenshot using Flameshot and uploads it to Flare.',
    deps: uploaderClientCatalog.flameshot.dependencies(options),
    env: options.useCompositor && 'export XDG_CURRENT_DESKTOP=sway',
    tempPrefix: 'flameshot',
    tool: 'Flameshot',
    captureCmd: 'flameshot gui --raw > "$TEMP_FILE" 2>/dev/null',
    useWayland: options.useWayland,
  })
}

export function spectacleScript(
  target: ScriptTarget,
  options: UploaderOptions<'spectacle'>
) {
  if (options.scriptType !== 'screenshot')
    return spectacleRecordingScript(target, options)
  return screenshotScript({
    target,
    title: 'Spectacle Screenshots',
    about:
      "This script captures a screenshot using KDE's Spectacle and uploads it to Flare.",
    deps: uploaderClientCatalog.spectacle.dependencies(options),
    tempPrefix: 'spectacle',
    tool: 'Spectacle',
    captureCmd: `spectacle ${spectacleArgs(SPECTACLE_CAPTURE_MODES[options.captureMode].flag, options.includePointer)}`,
    useWayland: options.useWayland,
  })
}

function spectacleRecordingScript(
  target: ScriptTarget,
  options: UploaderOptions<'spectacle'>
) {
  const { includePointer, recordingMode, useWayland } = options
  return `#!/bin/bash

${header(
  'Spectacle Screen Recording',
  "This script records the screen using KDE's Spectacle CLI and uploads it to Flare.",
  'R'
)}
#
# USAGE:
#   ./script.sh              - Start recording and auto-upload when done
#   ./script.sh --upload-last - Upload the most recent recording
#   ./script.sh /path/to/recording.mp4 - Upload specific file
#
# NOTES:
# - Requires Spectacle with CLI recording support (-R option)
# - Press Ctrl+C to stop recording
# - Recording will be automatically uploaded after stopping

${dependencyCheck(uploaderClientCatalog.spectacle.dependencies(options))}

${credentials(target)}

# Function to find the latest recording
find_latest_recording() {
  # Common paths where Spectacle saves recordings
  POSSIBLE_PATHS=(
    "$HOME/Videos"
    "$HOME/Pictures"
    "$HOME/Desktop"
    "$(xdg-user-dir VIDEOS 2>/dev/null || echo "$HOME/Videos")"
    "$(xdg-user-dir PICTURES 2>/dev/null || echo "$HOME/Pictures")"
  )

  LATEST_FILE=""
  LATEST_TIME=0

  for path in "\${POSSIBLE_PATHS[@]}"; do
    if [ -d "$path" ]; then
      # Look for recent video files (last 30 minutes)
      while IFS= read -r -d '' file; do
        if [ -f "$file" ]; then
          file_time=$(stat -c %Y "$file" 2>/dev/null || stat -f %m "$file" 2>/dev/null)
          if [ "$file_time" -gt "$LATEST_TIME" ] && [ "$file_time" -gt $(( $(date +%s) - 1800 )) ]; then
            LATEST_TIME=$file_time
            LATEST_FILE="$file"
          fi
        fi
      done < <(find "$path" -maxdepth 1 -type f \\( -name "*.mp4" -o -name "*.mkv" -o -name "*.webm" \\) -print0 2>/dev/null)
    fi
  done

  echo "$LATEST_FILE"
}

# Function to upload a recording file
upload_recording() {
  local RECORDING_FILE="$1"

  if [ ! -f "$RECORDING_FILE" ]; then
    echo "Error: Recording file not found: $RECORDING_FILE"
    exit 1
  fi

  echo "Found recording: $RECORDING_FILE"
  echo "File size: $(du -h "$RECORDING_FILE" | cut -f1)"

  # Detect MIME type for video files
  local ext="\${RECORDING_FILE##*.}"
  case "\${ext,,}" in
    mp4) MIME_TYPE="video/mp4" ;;
    mkv) MIME_TYPE="video/x-matroska" ;;
    webm) MIME_TYPE="video/webm" ;;
    avi) MIME_TYPE="video/x-msvideo" ;;
    mov) MIME_TYPE="video/quicktime" ;;
    wmv) MIME_TYPE="video/x-ms-wmv" ;;
    flv) MIME_TYPE="video/x-flv" ;;
    m4v) MIME_TYPE="video/x-m4v" ;;
    *) MIME_TYPE="video/mp4" ;;
  esac

  # Upload the recording
  echo "Uploading recording to $API_URL..."
${indent(upload({ file: '$RECORDING_FILE', type: '$MIME_TYPE', notice: 'Recording' }))}

${indent(shareLink(useWayland, 'Recording'))}
}

# Handle command line arguments
if [ "$1" = "--upload-last" ]; then
  # Upload the most recent recording without starting a new one
  RECORDING_FILE=$(find_latest_recording)
  if [ -z "$RECORDING_FILE" ]; then
    echo "No recent recording found in common directories."
    exit 1
  fi
  upload_recording "$RECORDING_FILE"
  exit 0
elif [ -n "$1" ] && [ -f "$1" ]; then
  # Upload specific file provided as argument
  upload_recording "$1"
  exit 0
fi

# Default behavior: Start recording and upload when done
echo "Starting ${recordingMode} recording with Spectacle..."
echo "Press Ctrl+C to stop recording and upload automatically."
echo ""

${createTempFile(
  '/tmp/spectacle-recording-XXXXXX.mp4',
  'Create temp file for recording'
)}

# Set up trap to handle Ctrl+C and upload the recording
trap 'echo ""; echo "Stopping recording..."; upload_recording "$TEMP_FILE"; exit 0' INT

echo "Recording started. File will be saved as: $TEMP_FILE"
echo "Press Ctrl+C when you want to stop recording and upload."

# Run spectacle recording (this will block until stopped)
if ! spectacle ${spectacleArgs(`-R ${SPECTACLE_RECORDING_MODES[recordingMode].flag}`, includePointer)}; then
  echo "Spectacle recording failed"
  rm -f "$TEMP_FILE"
  exit 1
fi

# If we get here, recording finished normally (not via Ctrl+C)
echo "Recording completed."
upload_recording "$TEMP_FILE"
exit 0`
}
