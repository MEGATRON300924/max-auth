import { Router } from "express";
import { connectedAccountsController } from "../controllers/connectedAccounts.controller";
import { discordController } from "../controllers/discord.controller";
import { microsoftController } from "../controllers/microsoft.controller";
import { githubController } from "../controllers/github.controller";
import { xController } from "../controllers/x.controller";
import { instagramController } from "../controllers/instagram.controller";
import { tiktokController } from "../controllers/tiktok.controller";
import { authenticateConnectedAccounts } from "../middleware/authenticateConnectedAccounts";
import { oauthRateLimiter } from "../middleware/rateLimiter";

const router = Router();

router.get("/spotify/callback", connectedAccountsController.spotifyCallback);
router.get("/google/calendar/callback", connectedAccountsController.googleCalendarCallback);
router.get("/discord/callback", discordController.callback);
router.get("/microsoft/callback", microsoftController.callback);
router.get("/github/callback", githubController.callback);
router.get("/x/callback", xController.callback);
router.get("/instagram/callback", instagramController.callback);
router.get("/tiktok/callback", tiktokController.callback);

router.use(authenticateConnectedAccounts);
router.get("/identity", connectedAccountsController.identity);

router.get("/google/calendar", connectedAccountsController.googleCalendarList);
router.get("/google/calendar/events", connectedAccountsController.googleCalendarEvents);
router.get("/google/calendar/events/:eventId", connectedAccountsController.googleCalendarEvent);
router.post("/google/calendar/events", connectedAccountsController.googleCalendarCreateEvent);
router.patch("/google/calendar/events/:eventId", connectedAccountsController.googleCalendarUpdateEvent);
router.delete("/google/calendar/events/:eventId", connectedAccountsController.googleCalendarDeleteEvent);

router.get("/google/drive/files", connectedAccountsController.googleDriveFiles);
router.get("/google/drive/files/:fileId", connectedAccountsController.googleDriveFile);
router.post("/google/drive/files", connectedAccountsController.googleDriveCreate);
router.patch("/google/drive/files/:fileId", connectedAccountsController.googleDriveUpdate);
router.delete("/google/drive/files/:fileId", connectedAccountsController.googleDriveDelete);

router.get("/google/docs/:documentId", connectedAccountsController.googleDoc);
router.post("/google/docs/:documentId/batchUpdate", connectedAccountsController.googleDocUpdate);

router.get("/google/sheets/:spreadsheetId", connectedAccountsController.googleSheet);
router.put("/google/sheets/:spreadsheetId/values", connectedAccountsController.googleSheetUpdate);

router.get("/google/slides/:presentationId", connectedAccountsController.googleSlides);
router.post("/google/slides/:presentationId/batchUpdate", connectedAccountsController.googleSlidesUpdate);

router.get("/google/gmail/drafts", connectedAccountsController.gmailDrafts);
router.get("/google/gmail/drafts/:draftId", connectedAccountsController.gmailDraft);
router.post("/google/gmail/drafts", connectedAccountsController.gmailDraftCreate);
router.put("/google/gmail/drafts/:draftId", connectedAccountsController.gmailDraftUpdate);
router.post("/google/gmail/drafts/:draftId/send", connectedAccountsController.gmailDraftSend);
router.delete("/google/gmail/drafts/:draftId", connectedAccountsController.gmailDraftDelete);
router.get("/google/gmail/messages", connectedAccountsController.gmailMessages);
router.get("/google/gmail/messages/:messageId", connectedAccountsController.gmailMessage);
router.post("/google/gmail/messages/send", connectedAccountsController.gmailSend);
router.post("/google/gmail/messages/:messageId/modify", connectedAccountsController.gmailModify);

router.get("/google/tasks/lists", connectedAccountsController.googleTaskLists);
router.get("/google/tasks", connectedAccountsController.googleTasks);
router.post("/google/tasks", connectedAccountsController.googleTaskCreate);
router.patch("/google/tasks/:taskId", connectedAccountsController.googleTaskUpdate);
router.delete("/google/tasks/:taskId", connectedAccountsController.googleTaskDelete);

router.get("/google/contacts", connectedAccountsController.googleContacts);
router.get("/google/youtube/channels", connectedAccountsController.googleYouTubeChannels);
router.get("/google/youtube/subscriptions", connectedAccountsController.googleYouTubeSubscriptions);
router.get("/google/youtube/search", connectedAccountsController.googleYouTubeSearch);
router.get("/google/youtube/videos", connectedAccountsController.googleYouTubeVideos);
router.get("/youtube-music/search", connectedAccountsController.youTubeMusicSearch);
router.get("/youtube-music/playlists", connectedAccountsController.youTubeMusicPlaylists);
router.get("/youtube-music/playlist-items", connectedAccountsController.youTubeMusicPlaylistItems);
router.get("/youtube-music/liked-songs", connectedAccountsController.youTubeMusicLikedSongs);

router.get("/spotify/connect", oauthRateLimiter, connectedAccountsController.spotifyConnect);
router.get("/google/calendar/connect", oauthRateLimiter, connectedAccountsController.googleCalendarConnect);
router.get("/google/youtube-music/connect", oauthRateLimiter, connectedAccountsController.youTubeMusicConnect);
router.post("/spotify/refresh", oauthRateLimiter, connectedAccountsController.spotifyRefresh);
router.get("/discord/connect", oauthRateLimiter, discordController.connect);
router.get("/microsoft/connect", oauthRateLimiter, microsoftController.connect);
router.get("/github/connect", oauthRateLimiter, githubController.connect);
router.get("/x/connect", oauthRateLimiter, xController.connect);
router.get("/instagram/connect", oauthRateLimiter, instagramController.connect);
router.get("/tiktok/connect", oauthRateLimiter, tiktokController.connect);
router.get("/microsoft/me", microsoftController.me);
router.get("/microsoft/mail", microsoftController.mail);
router.get("/microsoft/calendar/events", microsoftController.calendarEvents);
router.get("/microsoft/drive/files", microsoftController.driveFiles);
router.get("/microsoft/todo/lists", microsoftController.todoLists);
router.get("/microsoft/todo/tasks", microsoftController.todoTasks);
router.get("/microsoft/contacts", microsoftController.contacts);
router.post("/microsoft/mail/send", microsoftController.sendMail);
router.get("/discord/me", discordController.me);
router.get("/discord/guilds", discordController.guilds);
router.get("/github/me", githubController.me);
router.get("/github/repos", githubController.repos);
router.get("/x/me", xController.me);
router.get("/x/posts", xController.posts);
router.get("/instagram/me", instagramController.me);
router.get("/tiktok/me", tiktokController.me);
router.get("/tiktok/videos", tiktokController.videos);
router.post("/tiktok/refresh", oauthRateLimiter, tiktokController.refresh);

router.get("/", connectedAccountsController.list);
router.delete("/:accountId", connectedAccountsController.unlink);

export default router;
