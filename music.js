const {
  createAudioResource,
  AudioPlayerStatus,
  VoiceConnectionStatus,
} = require("@discordjs/voice");
const { spawn, spawnSync } = require("node:child_process");
const { Transform } = require("node:stream");
const ffmpeg = require("ffmpeg-static");
const play = require("play-dl");
const { download: downloadYtDlp } = require("@distube/yt-dlp");
const path = require("path");
const fs = require("fs");
const { sendNowPlaying, closeNowPlaying } = require("./nowplaying");

const MAX_PLAYLIST_TRACKS = 100;

function getIdleTimeoutMs() {
  const configuredTimeout = Number.parseInt(
    process.env.MUSIC_IDLE_TIMEOUT_MS,
    10,
  );
  return Number.isFinite(configuredTimeout) && configuredTimeout > 0
    ? configuredTimeout
    : 60 * 60 * 1000;
}

function monitorAudioStream(stream) {
  const monitor = new Transform({
    transform(chunk, encoding, callback) {
      callback(null, chunk);
    },
  });

  stream.on("error", (error) => monitor.destroy(error));

  return stream.pipe(monitor);
}

function getYoutubeVideoId(url) {
  try {
    const parsedUrl = new URL(url);
    const hostname = parsedUrl.hostname.toLowerCase().replace(/^www\./, "");
    let videoId;

    if (hostname === "youtu.be") {
      videoId = parsedUrl.pathname.split("/").filter(Boolean)[0];
    } else if (
      hostname === "youtube.com" ||
      hostname.endsWith(".youtube.com") ||
      hostname === "youtube-nocookie.com" ||
      hostname.endsWith(".youtube-nocookie.com")
    ) {
      videoId = parsedUrl.searchParams.get("v");
      if (!videoId) {
        videoId = parsedUrl.pathname.split("/").filter(Boolean)[1];
      }
    }

    return videoId && /^[\w-]{11}$/.test(videoId) ? videoId : null;
  } catch (error) {
    return null;
  }
}

function clearIdleDisconnect(playerObj) {
  if (playerObj && playerObj.idleTimer) {
    clearTimeout(playerObj.idleTimer);
    playerObj.idleTimer = null;
  }
}

function scheduleIdleDisconnect(guildId, message, queues, playerObj) {
  clearIdleDisconnect(playerObj);
  const timeoutMs = getIdleTimeoutMs();

  playerObj.idleTimer = setTimeout(() => {
    if (queues.get(guildId) !== playerObj) return;

    playerObj.idleTimer = null;
    if (
      playerObj.queue.length > 0 ||
      playerObj.player.state.status !== AudioPlayerStatus.Idle
    )
      return;

    queues.delete(guildId);
    if (playerObj.connection.state.status !== VoiceConnectionStatus.Destroyed) {
      playerObj.connection.destroy();
    }

    if (message && message.channel) {
      message.channel.send(
        `👋 Disconnected after ${Math.ceil(timeoutMs / 60000)} minutes of inactivity.`,
      );
    }
  }, timeoutMs);
}

function formatYtDlpTimestamp(totalSeconds) {
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function ytDlpCookiesArgs() {
  const candidates = [
    process.env.YT_DLP_COOKIES,
    path.join(__dirname, "cookies.txt"),
    path.join(process.env.HOME || "", ".config", "yt-dlp", "cookies.txt"),
  ].filter(Boolean);
  const cookiesPath = candidates.find((p) => fs.existsSync(p));
  return cookiesPath ? ["--cookies", cookiesPath] : [];
}

function ytDlpProxyArgs() {
  const proxy = process.env.YT_DLP_PROXY || "socks5://127.0.0.1:1080";
  if (!proxy || proxy.toLowerCase() === "off") return [];
  return ["--proxy", proxy];
}

const YT_DLP_ROUTES = ["warp", "warp", "cookies", "warp-cookies"];

function ytDlpRouteArgs(route) {
  if (route === "cookies") return ytDlpCookiesArgs();
  if (route === "warp-cookies") return [...ytDlpProxyArgs(), ...ytDlpCookiesArgs()];
  if (route === "direct") return [];
  return ytDlpProxyArgs().length ? ytDlpProxyArgs() : ytDlpCookiesArgs();
}

function buildYtDlpArgs(url, seekSeconds = null, route = "warp") {
  const args = [
    "-f",
    "bestaudio/best",
    "--no-playlist",
    "--quiet",
    "--no-warnings",
    "--js-runtimes",
    "node",
    ...ytDlpRouteArgs(route),
  ];

  if (seekSeconds !== null) {
    args.push(
      "--download-sections",
      `*${formatYtDlpTimestamp(seekSeconds)}-inf`,
    );
  }

  args.push("-o", "-", url);
  return args;
}

function resolveYtDlpPath() {
  if (process.env.YT_DLP_PATH && fs.existsSync(process.env.YT_DLP_PATH)) {
    return { command: process.env.YT_DLP_PATH, args: buildYtDlpArgs("URL") };
  }

  const candidates = [
    path.join(
      process.env.APPDATA || "",
      "Python",
      "Python314",
      "Scripts",
      "yt-dlp.exe",
    ),
    path.join(
      process.env.APPDATA || "",
      "Python",
      "Python313",
      "Scripts",
      "yt-dlp.exe",
    ),
    path.join(
      process.env.APPDATA || "",
      "Python",
      "Python312",
      "Scripts",
      "yt-dlp.exe",
    ),
    path.join(
      process.env.APPDATA || "",
      "Python",
      "Python311",
      "Scripts",
      "yt-dlp.exe",
    ),
    path.join(
      process.env.APPDATA || "",
      "Python",
      "Python310",
      "Scripts",
      "yt-dlp.exe",
    ),
    path.join(
      process.env.LOCALAPPDATA || "",
      "Programs",
      "Python",
      "Python314",
      "Scripts",
      "yt-dlp.exe",
    ),
    path.join(
      process.env.LOCALAPPDATA || "",
      "Programs",
      "Python",
      "Python313",
      "Scripts",
      "yt-dlp.exe",
    ),
    path.join(
      process.env.LOCALAPPDATA || "",
      "Programs",
      "Python",
      "Python312",
      "Scripts",
      "yt-dlp.exe",
    ),
    path.join(
      __dirname,
      "node_modules",
      "@distube",
      "yt-dlp",
      "bin",
      process.platform === "win32" ? "yt-dlp.exe" : "yt-dlp",
    ),
  ];

  const actualPath = candidates.find(
    (candidate) => candidate && fs.existsSync(candidate),
  );
  if (actualPath) {
    return { command: actualPath, args: buildYtDlpArgs("URL") };
  }

  const pythonFallbacks =
    process.platform === "win32"
      ? ["py", "python", "python3"]
      : ["python3", "python"];
  for (const python of pythonFallbacks) {
    try {
      const probe = spawnSync(python, ["-m", "yt_dlp", "--version"], {
        stdio: "ignore",
      });
      if (probe.status === 0) {
        return {
          command: python,
          args: ["-m", "yt_dlp", ...buildYtDlpArgs("URL")],
        };
      }
    } catch (err) {
      // Ignore and keep trying.
    }
  }

  return null;
}

async function ensureYtDlpAvailable() {
  const packageBin = path.join(
    process.env.YTDLP_DIR ||
      path.join(__dirname, "node_modules", "@distube", "yt-dlp", "bin"),
    process.env.YTDLP_FILENAME ||
      `yt-dlp${process.platform === "win32" ? ".exe" : ""}`,
  );
  let ytDlpConfig = resolveYtDlpPath();
  if (!ytDlpConfig) {
    await downloadYtDlp();
    ytDlpConfig = { command: packageBin, args: buildYtDlpArgs("URL") };
  }

  if (path.resolve(ytDlpConfig.command) === path.resolve(packageBin)) {
    let previousSize = -1;
    let stableChecks = 0;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      try {
        const { size } = await fs.promises.stat(packageBin);
        if (size > 0 && size === previousSize) {
          stableChecks += 1;
          if (stableChecks >= 10) return ytDlpConfig;
        } else {
          stableChecks = 0;
        }
        previousSize = size;
      } catch (err) {
        previousSize = -1;
        stableChecks = 0;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    throw new Error(`yt-dlp binary did not finish downloading: ${packageBin}`);
  }

  return ytDlpConfig;
}

function formatYtDlpDuration(duration) {
  if (!Number.isFinite(duration) || duration < 0) return undefined;

  const totalSeconds = Math.floor(duration);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`
    : `${minutes}:${String(seconds).padStart(2, "0")}`;
}

async function fetchYtDlpEntriesAttempt(target, playlistEnd, route) {
  const ytDlpConfig = await ensureYtDlpAvailable();
  const formatArgsIndex = ytDlpConfig.args.indexOf("-f");
  const prefixArgs =
    formatArgsIndex === -1 ? [] : ytDlpConfig.args.slice(0, formatArgsIndex);
  const ytDlpArgs = [
    ...prefixArgs,
    "--flat-playlist",
    "--dump-json",
    "--ignore-errors",
    "--quiet",
    "--no-warnings",
    "--extractor-args",
    "youtube:player_client=android,web",
    ...ytDlpRouteArgs(route),
  ];
  if (playlistEnd !== null) {
    ytDlpArgs.push("--playlist-end", String(playlistEnd));
  }
  ytDlpArgs.push(target);

  return new Promise((resolve, reject) => {
    const ytDlp = spawn(ytDlpConfig.command, ytDlpArgs, {
      stdio: ["ignore", "pipe", "pipe"],
      shell: false,
    });
    let output = "";
    let errorOutput = "";

    ytDlp.stdout.on("data", (chunk) => {
      output += chunk.toString();
    });
    ytDlp.stderr.on("data", (chunk) => {
      errorOutput += chunk.toString();
    });
    ytDlp.on("error", (error) => {
      reject(new Error(`Failed to start yt-dlp for YouTube lookup: ${error.message}`));
    });
    ytDlp.on("close", (code) => {
      const entries = [];
      try {
        for (const line of output.split(/\r?\n/).filter(Boolean)) {
          entries.push(JSON.parse(line));
        }
      } catch (error) {
        reject(new Error(`Could not parse yt-dlp output: ${error.message}`));
        return;
      }

      if (entries.length === 0) {
        reject(
          new Error(
            `yt-dlp could not load YouTube entries: ${errorOutput.trim() || `exited with code ${code}`}`,
          ),
        );
        return;
      }

      resolve(
        entries
          .map((entry) => ({
            source:
              entry.webpage_url ||
              (typeof entry.url === "string" && /^https?:\/\//i.test(entry.url)
                ? entry.url
                : null) ||
              (entry.id
                ? `https://www.youtube.com/watch?v=${encodeURIComponent(entry.id)}`
                : null),
            title: entry.title || entry.id,
            channel: entry.channel || entry.uploader
              ? { name: entry.channel || entry.uploader }
              : undefined,
            durationRaw:
              entry.duration_string || formatYtDlpDuration(entry.duration),
            live: entry.is_live === true || entry.live_status === "is_live",
            upcoming: entry.live_status === "is_upcoming",
            views: entry.view_count,
          }))
          .filter((entry) => entry.source),
      );
    });
  });
}

async function fetchYtDlpEntries(target, playlistEnd = null) {
  let lastError;
  for (let attempt = 0; attempt < YT_DLP_ROUTES.length; attempt += 1) {
    try {
      return await fetchYtDlpEntriesAttempt(
        target,
        playlistEnd,
        YT_DLP_ROUTES[attempt],
      );
    } catch (error) {
      lastError = error;
      console.error(
        `[yt-dlp] lookup failed via ${YT_DLP_ROUTES[attempt]} (attempt ${attempt + 1}/${YT_DLP_ROUTES.length}): ${error.message}`,
      );
      if (attempt < YT_DLP_ROUTES.length - 1) {
        await new Promise((resolve) => setTimeout(resolve, 2000 * (attempt + 1)));
      }
    }
  }
  throw lastError;
}

function fetchYoutubePlaylist(url) {
  return fetchYtDlpEntries(url, MAX_PLAYLIST_TRACKS + 1).then((tracks) => ({
    tracks: tracks.slice(0, MAX_PLAYLIST_TRACKS),
    truncated: tracks.length > MAX_PLAYLIST_TRACKS,
  }));
}

function searchYoutubeVideos(query, limit = 10) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 25) {
    throw new RangeError("YouTube search limit must be between 1 and 25.");
  }
  return fetchYtDlpEntries(`ytsearch${limit}:${query}`);
}

async function createYtDlpAudioStream(url, seekSeconds = null, onStreamFailure = null, route = "warp") {
  const ytDlpConfig = await ensureYtDlpAvailable();
  const formatArgsIndex = ytDlpConfig.args.indexOf("-f");
  const prefixArgs =
    formatArgsIndex === -1 ? [] : ytDlpConfig.args.slice(0, formatArgsIndex);
  const ytDlpArgs = [...prefixArgs, ...buildYtDlpArgs("URL", seekSeconds, route)].map(
    (arg) => (arg === "URL" ? url : arg),
  );
  const ytDlp = spawn(ytDlpConfig.command, ytDlpArgs, {
    stdio: ["ignore", "pipe", "pipe"],
    shell: false,
  });

  let ytDlpError = "";
  ytDlp.stderr.on("data", (chunk) => {
    ytDlpError += chunk.toString();
  });

  const ffmpegProcess = spawn(
    ffmpeg,
    ["-i", "pipe:0", "-f", "s16le", "-ar", "48000", "-ac", "2", "pipe:1"],
    {
      stdio: ["pipe", "pipe", "pipe"],
      shell: false,
    },
  );

  let ffmpegError = "";
  let streamFailureReported = false;
  const reportStreamFailure = (error, retryable = true) => {
    if (streamFailureReported) return;
    streamFailureReported = true;
    if (typeof onStreamFailure === "function") {
      onStreamFailure(error, retryable);
    }
  };

  ffmpegProcess.stderr.on("data", (chunk) => {
    ffmpegError += chunk.toString();
  });

  const output = monitorAudioStream(ffmpegProcess.stdout);

  ytDlp.on("error", (err) => {
    console.error(`[audio] yt-dlp spawn error: ${err.message}`);
    reportStreamFailure(`Failed to start yt-dlp: ${err.message}`, false);
    ffmpegProcess.stdin.destroy();
    output.destroy(new Error(`Failed to start yt-dlp: ${err.message}`));
  });

  ffmpegProcess.stdin.on("error", (err) => {
    if (err.code !== "EPIPE") {
      console.error(`ffmpeg input stream error: ${err.message}`);
    }
  });

  ffmpegProcess.on("error", (err) => {
    console.error(`[audio] ffmpeg spawn error: ${err.message}`);
    reportStreamFailure(`Failed to start ffmpeg: ${err.message}`, false);
    if (ytDlp.exitCode === null && !ytDlp.killed) {
      ytDlp.kill();
    }
    output.destroy(new Error(`Failed to start ffmpeg: ${err.message}`));
  });

  output.on("close", () => {
    if (ytDlp.exitCode === null && !ytDlp.killed) {
      ytDlp.kill();
    }
    if (ffmpegProcess.exitCode === null && !ffmpegProcess.killed) {
      ffmpegProcess.kill();
    }
  });

  ytDlp.stdout.pipe(ffmpegProcess.stdin);

  ytDlp.on("close", (code) => {
    if (code !== 0) {
      const error = `yt-dlp failed while resolving audio: ${ytDlpError || "unknown yt-dlp error"}`;
      const retryable = !/requested format is not available/i.test(ytDlpError);
      reportStreamFailure(error, retryable);
      ffmpegProcess.stdin.destroy();
      output.destroy(new Error(error));
    }
  });

  ffmpegProcess.on("close", (code) => {
    if (ytDlp.exitCode === null && !ytDlp.killed) {
      ytDlp.kill();
    }
    const ffmpegReportedCorruption =
      /partial file|corrupt (?:input )?packet|invalid data found/i.test(
        ffmpegError,
      );
    if (code !== 0 && !ffmpegError.includes("Output file")) {
      if (ytDlp.exitCode === 0) {
        const error = ffmpegReportedCorruption
          ? `ffmpeg reported an incomplete or corrupt stream: ${ffmpegError.trim().slice(-500)}`
          : `ffmpeg failed while converting audio: ${ffmpegError || "unknown ffmpeg error"}`;
        reportStreamFailure(error);
        output.destroy(new Error(error));
      }
    }
  });

  return { stream: output, type: "raw" };
}

function createLocalAudioStream(filePath, seekSeconds) {
  const ffmpegProcess = spawn(
    ffmpeg,
    [
      "-ss",
      String(seekSeconds),
      "-i",
      filePath,
      "-f",
      "s16le",
      "-ar",
      "48000",
      "-ac",
      "2",
      "pipe:1",
    ],
    {
      stdio: ["ignore", "pipe", "pipe"],
      shell: false,
    },
  );

  let ffmpegError = "";
  ffmpegProcess.stderr.on("data", (chunk) => {
    ffmpegError += chunk.toString();
  });

  const output = monitorAudioStream(ffmpegProcess.stdout);
  ffmpegProcess.on("error", (err) => {
    console.error(`[audio] ffmpeg spawn error: ${err.message}`);
    output.destroy(new Error(`Failed to start ffmpeg: ${err.message}`));
  });
  output.on("close", () => {
    if (ffmpegProcess.exitCode === null && !ffmpegProcess.killed) {
      ffmpegProcess.kill();
    }
  });
  ffmpegProcess.on("close", (code) => {
    if (code !== 0 && !ffmpegError.includes("Output file")) {
      output.destroy(
        new Error(
          `ffmpeg failed while seeking in local audio: ${ffmpegError || "unknown ffmpeg error"}`,
        ),
      );
    }
  });

  return { stream: output, type: "raw" };
}

async function createSeekAudioStream(item, seekSeconds) {
  if (!Number.isSafeInteger(seekSeconds) || seekSeconds < 0) {
    throw new Error(
      "Seek position must be a non-negative whole number of seconds.",
    );
  }

  if (item.type === "local") {
    const filePath = path.resolve(__dirname, item.source);
    if (!fs.existsSync(filePath)) {
      throw new Error(`Local audio file not found: ${filePath}`);
    }
    return createLocalAudioStream(filePath, seekSeconds);
  }

  if (item.type === "youtube" || item.type === "soundcloud") {
    return createYtDlpAudioStream(item.source, seekSeconds);
  }

  throw new Error(`Seeking is not supported for source type: ${item.type}`);
}

function createYoutubeAudioStream(url, onStreamFailure = null, route = "warp") {
  return play
    .stream(url, {
      discordPlayerCompatibility: true,
    })
    .then((info) => {
      const stream = monitorAudioStream(info.stream);
      if (typeof onStreamFailure === "function") {
        stream.on("error", (error) => {
          onStreamFailure(error.message || String(error));
        });
      }
      return { stream, type: info.type };
    })
    .catch(async (playDlError) => {
      return createYtDlpAudioStream(url, null, onStreamFailure, route).catch((downloadError) => {
        throw new Error(
          `play-dl failed: ${playDlError.message}; yt-dlp download failed: ${downloadError.message}`,
        );
      });
    });
}

async function playNext(guildId, message, queues) {
  const playerObj = queues.get(guildId);
  if (!playerObj) return;

  if (playerObj.queue.length === 0) {
    closeNowPlaying(playerObj);
    scheduleIdleDisconnect(guildId, message, queues, playerObj);
    if (playerObj.player.state.status !== AudioPlayerStatus.Idle) {
      playerObj.player.stop();
    }
    if (message && message.channel) {
      const timeoutMinutes = Math.ceil(getIdleTimeoutMs() / 60000);
      message.channel.send(
        `✅ Queue finished. I'll disconnect after ${timeoutMinutes} minutes of inactivity.`,
      );
    }
    return;
  }

  clearIdleDisconnect(playerObj);
  const nextItem = playerObj.queue[0];
  playerObj.currentItem = nextItem;
  playerObj.seekOffsetSeconds = 0;
  let resource;

  if (!nextItem || !nextItem.source) {
    console.error(`[${guildId}] Invalid song object retrieved. Skipping.`);
    if (message && message.channel) {
      message.channel.send(
        "❌ Error: Malformed song data encountered, skipping...",
      );
    }
    return playNext(guildId, message, queues);
  }

  try {
    if (nextItem.type === "local") {
      const filePath = path.resolve(__dirname, nextItem.source);
      resource = createAudioResource(filePath);
    } else     if (nextItem.type === "youtube") {
    const route =
      YT_DLP_ROUTES[Math.min(nextItem.retryCount || 0, YT_DLP_ROUTES.length - 1)];
    console.log(`[yt-dlp] playing ${nextItem.title} via ${route}`);
    const youtubeStream = await createYoutubeAudioStream(
      nextItem.source,
      (error, retryable) => {
        playerObj.streamFailure = {
          source: nextItem.source,
          error,
          retryable,
        };
      },
      route,
    );
      resource = createAudioResource(youtubeStream.stream, {
        inputType: youtubeStream.type || "raw",
        inlineVolume: true,
      });
    } else if (nextItem.type === "soundcloud") {
      const yt_info = await play.stream(nextItem.source, {
        discordPlayerCompatibility: true,
      });

      resource = createAudioResource(yt_info.stream, {
        inputType: yt_info.type,
        inlineVolume: true,
      });
    }

    playerObj.player.play(resource);
    if (message && message.channel) {
      await sendNowPlaying(message, playerObj);
    }
  } catch (err) {
    console.error("Error playing item:", err);
    playerObj.queue.shift();
    if (message && message.channel) {
      message.channel.send(
        `❌ Error playing **${nextItem.title}**, skipping...`,
      );
    }
    playNext(guildId, message, queues);
  }
}

module.exports = {
  createYoutubeAudioStream,
  createSeekAudioStream,
  fetchYoutubePlaylist,
  searchYoutubeVideos,
  clearIdleDisconnect,
  playNext,
  resolveYtDlpPath,
};
