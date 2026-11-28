const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  StringSelectMenuBuilder,
} = require("discord.js");
const { searchYoutubeVideos } = require("./music");

const SEARCH_RESULT_LIMIT = 6;
const RESULTS_PER_PAGE = 3;
const SELECTION_TIMEOUT_MS = 60_000;

function truncate(value, limit) {
  const characters = Array.from(value || "");
  return characters.length > limit
    ? `${characters.slice(0, limit - 1).join("")}…`
    : characters.join("");
}

function getVideoDetails(video) {
  const channel =
    video.channel && video.channel.name
      ? video.channel.name
      : "Unknown channel";
  const duration = video.live
    ? "LIVE"
    : video.upcoming
      ? "Upcoming"
      : video.durationRaw || "Duration unknown";
  const views = Number.isFinite(video.views)
    ? `${new Intl.NumberFormat("en-US").format(video.views)} views`
    : null;

  return [channel, duration, views].filter(Boolean).join(" • ");
}

function buildSearchPage(query, videos, page) {
  const start = page * RESULTS_PER_PAGE;
  const pageVideos = videos.slice(start, start + RESULTS_PER_PAGE);
  const totalPages = Math.ceil(videos.length / RESULTS_PER_PAGE);
  const descriptions = pageVideos.map((video, index) => {
    const position = start + index + 1;
    return `**${position}. ${truncate(video.title || "Untitled video", 150)}**\n${truncate(getVideoDetails(video), 200)}`;
  });

  const menu = new StringSelectMenuBuilder()
    .setCustomId("youtube-search-select")
    .setPlaceholder("Choose a video")
    .addOptions(
      pageVideos.map((video, index) => ({
        label: truncate(video.title || "Untitled video", 100),
        description: truncate(getVideoDetails(video), 100),
        value: String(start + index),
      })),
    );

  const navigation = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("youtube-search-previous")
      .setLabel("Previous")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(page === 0),
    new ButtonBuilder()
      .setCustomId("youtube-search-next")
      .setLabel("Next")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(page >= totalPages - 1),
    new ButtonBuilder()
      .setCustomId("youtube-search-cancel")
      .setLabel("Cancel")
      .setStyle(ButtonStyle.Danger),
  );

  return {
    embeds: [
      new EmbedBuilder()
        .setColor(0xeea990)
        .setTitle("Choose a YouTube result")
        .setDescription(
          `Search: **${truncate(query, 150)}**\n\n${descriptions.join("\n\n")}`,
        )
        .setFooter({
          text: `Page ${page + 1}/${totalPages} • Select a video or cancel`,
        }),
    ],
    components: [new ActionRowBuilder().addComponents(menu), navigation],
    allowedMentions: { parse: [] },
  };
}

async function selectYouTubeSearchResult(message, query) {
  const results = await searchYoutubeVideos(query, SEARCH_RESULT_LIMIT);
  const videos = results
    .filter((result) => result && result.source)
    .map((result) => ({
      ...result,
      url: result.source,
      title: result.title || result.source,
    }));

  if (videos.length === 0) {
    await message.reply(
      "❌ Could not find any YouTube videos for that query. Try a more specific search.",
    );
    return null;
  }

  let page = 0;
  const prompt = await message.channel.send(
    buildSearchPage(query, videos, page),
  );

  return new Promise((resolve) => {
    let selectedVideo = null;
    let settled = false;
    const finish = (video) => {
      if (settled) return;
      settled = true;
      resolve(video);
    };
    const collector = prompt.createMessageComponentCollector({
      time: SELECTION_TIMEOUT_MS,
    });

    collector.on("collect", async (interaction) => {
      if (interaction.user.id !== message.author.id) {
        try {
          await interaction.reply({
            content:
              "Only the person who requested this search can choose a result.",
            ephemeral: true,
          });
        } catch (error) {
          console.error(
            "Could not reject an unauthorized search selection:",
            error,
          );
        }
        return;
      }

      try {
        if (interaction.customId === "youtube-search-select") {
          const index = Number(interaction.values[0]);
          selectedVideo = Number.isInteger(index) ? videos[index] : null;
          if (!selectedVideo) {
            await interaction.reply({
              content: "That search result is no longer available.",
              ephemeral: true,
            });
            return;
          }

          await interaction.update({
            content: `✅ Selected **${truncate(selectedVideo.title || "video", 150)}**.`,
            embeds: [],
            components: [],
          });
          collector.stop("selected");
          return;
        }

        if (interaction.customId === "youtube-search-cancel") {
          await interaction.update({
            content: "YouTube search cancelled.",
            embeds: [],
            components: [],
          });
          collector.stop("cancelled");
          return;
        }

        if (interaction.customId === "youtube-search-previous") {
          page = Math.max(0, page - 1);
        } else if (interaction.customId === "youtube-search-next") {
          page = Math.min(
            Math.ceil(videos.length / RESULTS_PER_PAGE) - 1,
            page + 1,
          );
        } else {
          return;
        }

        await interaction.update(buildSearchPage(query, videos, page));
      } catch (error) {
        console.error("Could not update the YouTube search selection:", error);
        if (!interaction.replied && !interaction.deferred) {
          await interaction.reply({
            content:
              "I couldn't update that search interaction. Please try again.",
            ephemeral: true,
          });
        }
      }
    });

    collector.on("end", async (_collected, reason) => {
      if (reason === "selected") {
        finish(selectedVideo);
        return;
      }

      if (reason !== "cancelled") {
        const content =
          reason === "time"
            ? "YouTube search selection timed out."
            : "YouTube search selection ended.";
        try {
          await prompt.edit({ content, embeds: [], components: [] });
        } catch (error) {
          console.error("Could not close the YouTube search prompt:", error);
        }
      }

      finish(null);
    });
  });
}

module.exports = {
  selectYouTubeSearchResult,
};
