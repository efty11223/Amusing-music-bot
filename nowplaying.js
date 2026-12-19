const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
} = require("discord.js");
const { AudioPlayerStatus } = require("@discordjs/voice");

const UPDATE_INTERVAL_MS = 10_000;
const BAR_LENGTH = 18;

function formatTime(totalSeconds) {
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0) return "0:00";
  const seconds = Math.floor(totalSeconds);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}`
    : `${minutes}:${String(secs).padStart(2, "0")}`;
}

// Accepts seconds (number) or "MM:SS" / "HH:MM:SS" strings (durationRaw).
function parseDuration(value) {
  if (Number.isFinite(value) && value > 0) return value;
  if (typeof value !== "string") return null;
  const parts = value.trim().split(":").map(Number);
  if (!parts.length || parts.some((n) => !Number.isFinite(n))) return null;
  return parts.reduce((total, n) => total * 60 + n, 0) || null;
}

function progressBar(elapsed, duration) {
  if (!duration) return "▬".repeat(BAR_LENGTH);
  const ratio = Math.min(1, Math.max(0, elapsed / duration));
  const filled = Math.round(ratio * BAR_LENGTH);
  return "▬".repeat(filled) + "🔘" + "─".repeat(Math.max(0, BAR_LENGTH - filled));
}

function getElapsedSeconds(playerObj) {
  const resource = playerObj.player && playerObj.player.state.resource;
  const playedMs = resource ? resource.playbackDuration || 0 : 0;
  return (playerObj.seekOffsetSeconds || 0) + playedMs / 1000;
}

function getYoutubeVideoId(url) {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    let id = null;
    if (host === "youtu.be") id = parsed.pathname.split("/").filter(Boolean)[0];
    else if (host === "youtube.com" || host.endsWith(".youtube.com")) {
      id = parsed.searchParams.get("v") || parsed.pathname.split("/").filter(Boolean)[1];
    }
    return id && /^[\w-]{11}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

function buildNowPlaying(playerObj) {
  const item = playerObj.currentItem || playerObj.queue[0];
  const paused = playerObj.player.state.status === AudioPlayerStatus.Paused;
  const duration = parseDuration(item && (item.durationSeconds || item.durationRaw));
  const elapsed = getElapsedSeconds(playerObj);

  const embed = new EmbedBuilder()
    .setColor(0xeea990)
    .setTitle(paused ? "⏸ Paused" : "🎶 Now Playing")
    .setDescription(`**${item ? item.title : "Unknown track"}**`);

  if (item && /^https?:\/\//i.test(item.source || "")) embed.setURL(item.source);

  const videoId = item && item.type === "youtube" ? getYoutubeVideoId(item.source) : null;
  if (videoId) embed.setThumbnail(`https://img.youtube.com/vi/${videoId}/hqdefault.jpg`);

  embed.addFields({
    name: duration
      ? `${formatTime(elapsed)} / ${formatTime(duration)}`
      : formatTime(elapsed),
    value: progressBar(elapsed, duration),
  });

  const footer = [];
  if (item && item.requestedBy) footer.push(`Requested by ${item.requestedBy}`);
  if (playerObj.queue.length > 1) footer.push(`${playerObj.queue.length - 1} in queue`);
  if (footer.length) embed.setFooter({ text: footer.join(" • ") });

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("np-pause-resume")
      .setLabel(paused ? "▶ Resume" : "⏸ Pause")
      .setStyle(paused ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("np-skip")
      .setLabel("⏭ Skip")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("np-queue")
      .setLabel("📜 Queue")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("np-stop")
      .setLabel("⏹ Stop")
      .setStyle(ButtonStyle.Danger),
  );

  return { embeds: [embed], components: [row] };
}

function stopNowPlayingUpdates(playerObj) {
  if (playerObj && playerObj.nowPlayingTimer) {
    clearInterval(playerObj.nowPlayingTimer);
    playerObj.nowPlayingTimer = null;
  }
}

// Sends a fresh now-playing card (replacing any previous one) and keeps
// its progress bar updated until the track changes or playback stops.
async function sendNowPlaying(message, playerObj) {
  stopNowPlayingUpdates(playerObj);
  if (playerObj.nowPlayingMessage) {
    try {
      await playerObj.nowPlayingMessage.edit({ components: [] });
    } catch {
      // Previous card already gone; nothing to clean up.
    }
    playerObj.nowPlayingMessage = null;
  }
  if (!message || !message.channel) return;

  try {
    playerObj.nowPlayingMessage = await message.channel.send(
      buildNowPlaying(playerObj),
    );
  } catch (error) {
    console.error("Could not send now playing card:", error);
    return;
  }

  playerObj.nowPlayingTimer = setInterval(async () => {
    if (!playerObj.nowPlayingMessage || !playerObj.currentItem) {
      stopNowPlayingUpdates(playerObj);
      return;
    }
    try {
      await playerObj.nowPlayingMessage.edit(buildNowPlaying(playerObj));
    } catch {
      stopNowPlayingUpdates(playerObj);
      playerObj.nowPlayingMessage = null;
    }
  }, UPDATE_INTERVAL_MS);
  if (playerObj.nowPlayingTimer.unref) playerObj.nowPlayingTimer.unref();
}

async function refreshNowPlaying(playerObj) {
  if (!playerObj || !playerObj.nowPlayingMessage) return;
  try {
    await playerObj.nowPlayingMessage.edit(buildNowPlaying(playerObj));
  } catch {
    stopNowPlayingUpdates(playerObj);
    playerObj.nowPlayingMessage = null;
  }
}

async function closeNowPlaying(playerObj, text) {
  stopNowPlayingUpdates(playerObj);
  if (playerObj && playerObj.nowPlayingMessage) {
    try {
      await playerObj.nowPlayingMessage.edit({
        content: text || undefined,
        embeds: [],
        components: [],
      });
    } catch {
      // Card already gone.
    }
    playerObj.nowPlayingMessage = null;
  }
}

module.exports = {
  buildNowPlaying,
  sendNowPlaying,
  refreshNowPlaying,
  closeNowPlaying,
  stopNowPlayingUpdates,
  formatTime,
  parseDuration,
};
