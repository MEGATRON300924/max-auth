export type IntegrationPlanCode = "FREE" | "STUDENT" | "PLUS" | "PRO" | "ULTRA" | "ONE" | "BUSINESS" | "ENTERPRISE";
export type IntegrationAccessLevel = "NONE" | "BASIC" | "FULL";
export type IntegrationStatus = "AVAILABLE" | "COMING_SOON" | "IN_DEVELOPMENT";

export interface IntegrationDefinition {
  id: string;
  name: string;
  category: "productivity" | "media" | "social" | "developer" | "education" | "ecosystem";
  provider: string;
  status: IntegrationStatus;
  description: string;
  planAccess: Partial<Record<IntegrationPlanCode, IntegrationAccessLevel>>;
  features: Array<{ key: string; name: string; permission: "READ" | "WRITE" | "EXECUTE" }>;
  organisationManaged?: boolean;
  entitlementKey?: "MAX_CODE";
}

const read = (key: string, name: string) => ({ key, name, permission: "READ" as const });
const write = (key: string, name: string) => ({ key, name, permission: "WRITE" as const });
const execute = (key: string, name: string) => ({ key, name, permission: "EXECUTE" as const });
const personalFull: Partial<Record<IntegrationPlanCode, IntegrationAccessLevel>> = {
  STUDENT: "FULL", PLUS: "FULL", PRO: "FULL", ULTRA: "FULL", ONE: "FULL"
};

export const INTEGRATION_CATALOG: IntegrationDefinition[] = [
  {
    id: "google_drive", name: "Google Drive", category: "productivity", provider: "GOOGLE",
    status: "AVAILABLE", description: "Browse, search and manage files in connected Google Drive accounts.",
    planAccess: { FREE: "BASIC", STUDENT: "FULL", PLUS: "FULL", PRO: "FULL", ULTRA: "FULL", ONE: "FULL" },
    features: [read("files.read", "Browse and read files"), write("files.manage", "Create, upload and organise files"), execute("files.delete", "Delete files")]
  },
  {
    id: "google_docs", name: "Google Docs", category: "productivity", provider: "GOOGLE",
    status: "AVAILABLE", description: "Read, create and edit Google documents.",
    planAccess: { FREE: "BASIC", STUDENT: "FULL", PLUS: "FULL", PRO: "FULL", ULTRA: "FULL", ONE: "FULL" },
    features: [read("documents.read", "Read documents"), write("documents.edit", "Create and edit documents")]
  },
  {
    id: "google_sheets", name: "Google Sheets", category: "productivity", provider: "GOOGLE",
    status: "AVAILABLE", description: "Read, create and update Google spreadsheets.",
    planAccess: personalFull,
    features: [read("spreadsheets.read", "Read spreadsheets"), write("spreadsheets.edit", "Create and edit spreadsheets")]
  },
  {
    id: "google_slides", name: "Google Slides", category: "productivity", provider: "GOOGLE",
    status: "AVAILABLE", description: "Read and update presentations in connected Google accounts.",
    planAccess: { FREE: "BASIC", STUDENT: "FULL", PLUS: "FULL", PRO: "FULL", ULTRA: "FULL", ONE: "FULL" },
    features: [read("presentations.read", "Read presentations"), write("presentations.edit", "Create and edit presentations")]
  },
  {
    id: "google_tasks", name: "Google Tasks", category: "productivity", provider: "GOOGLE",
    status: "AVAILABLE", description: "Read and manage tasks in connected Google accounts.",
    planAccess: { FREE: "BASIC", STUDENT: "FULL", PLUS: "FULL", PRO: "FULL", ULTRA: "FULL", ONE: "FULL" },
    features: [read("tasks.read", "Read task lists and tasks"), write("tasks.manage", "Create and update tasks"), execute("tasks.delete", "Delete tasks")]
  },
  {
    id: "google_contacts", name: "Google Contacts", category: "productivity", provider: "GOOGLE",
    status: "AVAILABLE", description: "Read supported contacts from connected Google accounts.",
    planAccess: { FREE: "BASIC", STUDENT: "FULL", PLUS: "FULL", PRO: "FULL", ULTRA: "FULL", ONE: "FULL" },
    features: [read("contacts.read", "Read contacts")]
  },
  {
    id: "gmail", name: "Gmail", category: "productivity", provider: "GOOGLE",
    status: "AVAILABLE", description: "Search, read, draft and send email with granted Gmail permissions.",
    planAccess: { FREE: "BASIC", ...personalFull },
    features: [read("email.read", "Search and read email"), write("email.draft", "Create email drafts"), execute("email.send", "Send email")]
  },
  {
    id: "google_calendar", name: "Google Calendar", category: "productivity", provider: "GOOGLE",
    status: "AVAILABLE", description: "View and manage events in connected calendars.",
    planAccess: { FREE: "BASIC", STUDENT: "FULL", PLUS: "FULL", PRO: "FULL", ULTRA: "FULL", ONE: "FULL" },
    features: [read("calendar.read", "View calendars and events"), write("calendar.manage", "Create and update events"), execute("calendar.delete", "Delete events")]
  },
  {
    id: "spotify", name: "Spotify", category: "media", provider: "SPOTIFY",
    status: "AVAILABLE", description: "Discover music and use supported playback and library features.",
    planAccess: { FREE: "BASIC", STUDENT: "FULL", PLUS: "FULL", PRO: "FULL", ULTRA: "FULL", ONE: "FULL" },
    features: [read("music.discover", "Search and discover music"), write("playlists.manage", "Create and manage playlists"), execute("playback.control", "Control playback")]
  },
  {
    id: "youtube_music", name: "YouTube Music", category: "media", provider: "YOUTUBE_MUSIC",
    status: "AVAILABLE", description: "Search music and access supported playlists and library features.",
    planAccess: personalFull,
    features: [read("music.read", "Search and browse music"), write("library.manage", "Manage supported library items"), execute("playback.control", "Control supported playback")]
  },
  {
    id: "youtube", name: "YouTube", category: "media", provider: "GOOGLE",
    status: "AVAILABLE", description: "Search videos and retrieve supported public video information.",
    planAccess: { FREE: "BASIC", STUDENT: "FULL", PLUS: "FULL", PRO: "FULL", ULTRA: "FULL", ONE: "FULL" },
    features: [read("videos.search", "Search public videos"), read("channels.read", "Read supported channel information")]
  },
  {
    id: "discord", name: "Discord", category: "productivity", provider: "DISCORD",
    status: "AVAILABLE", description: "Access authorised Discord identity, servers and supported messaging features.",
    planAccess: personalFull,
    features: [read("discord.read", "Read authorised server information"), write("discord.message", "Send supported messages")]
  },
  {
    id: "github", name: "GitHub", category: "developer", provider: "GITHUB",
    status: "AVAILABLE", description: "Access authorised repositories and supported GitHub workflows.",
    planAccess: { ONE: "FULL" },
    entitlementKey: "MAX_CODE",
    features: [read("repositories.read", "Inspect repositories"), write("repositories.write", "Create and modify repository content"), execute("workflows.execute", "Run authorised repository workflows")]
  },
  {
    id: "gitlab", name: "GitLab", category: "developer", provider: "GITLAB",
    status: "COMING_SOON", description: "GitLab repository and merge request workflows.",
    planAccess: { ONE: "FULL" }, entitlementKey: "MAX_CODE",
    features: [read("repositories.read", "Inspect repositories"), write("repositories.write", "Modify repository content"), execute("pipelines.execute", "Run authorised pipelines")]
  },
  {
    id: "vercel", name: "Vercel", category: "developer", provider: "VERCEL",
    status: "IN_DEVELOPMENT", description: "Inspect projects, deployments, build logs and supported deployment operations.",
    planAccess: { ONE: "FULL" }, entitlementKey: "MAX_CODE",
    features: [read("deployments.read", "Inspect deployments and logs"), write("projects.write", "Manage supported project settings"), execute("deployments.execute", "Trigger authorised deployments")]
  },
  {
    id: "supabase", name: "Supabase", category: "developer", provider: "SUPABASE",
    status: "IN_DEVELOPMENT", description: "Inspect projects, database schemas and supported database operations.",
    planAccess: { ONE: "FULL" }, entitlementKey: "MAX_CODE",
    features: [read("database.read", "Inspect database resources"), write("database.write", "Modify authorised database resources"), execute("sql.execute", "Execute authorised SQL")]
  },
  {
    id: "render", name: "Render", category: "developer", provider: "RENDER",
    status: "IN_DEVELOPMENT", description: "Inspect services, deployments, logs and supported infrastructure operations.",
    planAccess: { ONE: "FULL" }, entitlementKey: "MAX_CODE",
    features: [read("services.read", "Inspect services and logs"), write("services.write", "Manage supported service settings"), execute("deployments.execute", "Trigger authorised deployments")]
  },
  {
    id: "cloudflare", name: "Cloudflare", category: "developer", provider: "CLOUDFLARE",
    status: "COMING_SOON", description: "Manage supported Cloudflare DNS, Workers and infrastructure resources.",
    planAccess: { ONE: "FULL" }, entitlementKey: "MAX_CODE",
    features: [read("infrastructure.read", "Inspect infrastructure"), write("infrastructure.write", "Modify authorised resources"), execute("workers.execute", "Deploy authorised Workers")]
  },
  {
    id: "google_classroom", name: "Google Classroom", category: "education", provider: "GOOGLE",
    status: "COMING_SOON", description: "Access supported classroom coursework and assignments.",
    planAccess: { STUDENT: "FULL", ONE: "FULL" }, organisationManaged: true,
    features: [read("classroom.read", "Read courses and assignments"), write("classroom.submit", "Submit supported coursework")]
  },
  {
    id: "microsoft_365", name: "Microsoft 365", category: "productivity", provider: "MICROSOFT",
    status: "AVAILABLE", description: "Access supported Microsoft mail, calendar, files and tasks.",
    planAccess: { STUDENT: "BASIC", PLUS: "FULL", PRO: "FULL", ULTRA: "FULL", ONE: "FULL" },
    features: [read("microsoft.read", "Read authorised Microsoft resources"), write("microsoft.write", "Create and update supported resources"), execute("microsoft.send", "Send supported messages")]
  },
  {
    id: "whatsapp", name: "WhatsApp Business", category: "social", provider: "WHATSAPP",
    status: "IN_DEVELOPMENT", description: "Connect an authorised WhatsApp Business account to manage approved templates and business conversations.",
    planAccess: personalFull,
    features: [read("whatsapp.profile.read", "Read business profile and phone numbers"), read("whatsapp.messages.read", "Read authorised inbound conversations"), write("whatsapp.templates.manage", "Manage approved message templates"), execute("whatsapp.messages.send", "Send approved business messages")]
  },
  {
    id: "notion", name: "Notion", category: "productivity", provider: "NOTION",
    status: "AVAILABLE", description: "Search, read and manage authorised Notion pages and databases.",
    planAccess: personalFull,
    features: [read("notion.search", "Search pages and databases"), read("notion.pages.read", "Read pages and database items"), write("notion.pages.manage", "Create and update pages"), write("notion.databases.manage", "Manage supported database items")]
  },
  {
    id: "slack", name: "Slack", category: "productivity", provider: "SLACK",
    status: "IN_DEVELOPMENT", description: "Search authorised workspaces, summarise conversations and manage approved channel messages.",
    planAccess: personalFull,
    features: [read("slack.channels.read", "Read authorised channels"), read("slack.messages.read", "Search and read messages"), write("slack.messages.send", "Send channel and direct messages"), write("slack.files.upload", "Upload approved files")]
  },
  {
    id: "trello", name: "Trello", category: "productivity", provider: "TRELLO",
    status: "AVAILABLE", description: "Manage boards, lists, cards, due dates and comments.",
    planAccess: personalFull,
    features: [read("trello.boards.read", "Read boards and lists"), read("trello.cards.read", "Read cards and comments"), write("trello.cards.manage", "Create and update cards"), execute("trello.cards.archive", "Archive cards")]
  },
  {
    id: "linear", name: "Linear", category: "developer", provider: "LINEAR",
    status: "AVAILABLE", description: "Manage engineering issues, projects, cycles and comments.",
    planAccess: personalFull,
    features: [read("linear.issues.read", "Read issues"), read("linear.projects.read", "Read projects"), read("linear.cycles.read", "Read cycles"), write("linear.issues.manage", "Create and update issues"), write("linear.comments.manage", "Create issue comments")]
  },
  {
    id: "paystack", name: "Paystack", category: "productivity", provider: "PAYSTACK",
    status: "IN_DEVELOPMENT", description: "Connect a merchant account to verify transactions and manage approved payment workflows.",
    planAccess: personalFull,
    features: [read("paystack.transactions.read", "Read and verify transactions"), read("paystack.customers.read", "Read customer records"), write("paystack.payment_links.manage", "Create payment links"), execute("paystack.refunds.create", "Initiate refunds with explicit confirmation")]
  },
  {
    id: "zoom", name: "Zoom", category: "productivity", provider: "ZOOM",
    status: "AVAILABLE", description: "Join and host Zoom meetings inside MAX Chat, schedule and manage authorised meetings, and retrieve eligible cloud recordings and transcripts.",
    planAccess: { ...personalFull, BUSINESS: "FULL", ENTERPRISE: "FULL" },
    features: [read("zoom.meetings.read", "Read meeting schedules, details and past attendance"), read("zoom.meetings.join", "Join Zoom meetings inside MAX Chat"), execute("zoom.meetings.host", "Start meetings as host in MAX Chat"), write("zoom.meetings.manage", "Schedule and update meetings"), execute("zoom.meetings.cancel", "Cancel a meeting after explicit confirmation"), read("zoom.recordings.read", "Retrieve authorised recordings and transcripts")]
  },
  {
    id: "figma", name: "Figma", category: "developer", provider: "FIGMA",
    status: "IN_DEVELOPMENT", description: "Inspect design files, projects, components, comments and supported collaboration workflows.",
    planAccess: personalFull,
    features: [read("figma.files.read", "Read design files and metadata"), read("figma.comments.read", "Read file comments"), write("figma.comments.create", "Create design comments"), read("figma.projects.read", "Read team projects")]
  },
  {
    id: "canva", name: "Canva", category: "productivity", provider: "CANVA",
    status: "IN_DEVELOPMENT", description: "Find designs, create designs from supported templates and export approved assets.",
    planAccess: personalFull,
    features: [read("canva.designs.read", "Browse existing designs"), write("canva.designs.create", "Create designs from supported templates"), write("canva.assets.upload", "Upload approved assets"), execute("canva.designs.export", "Export designs")]
  },
  {
    id: "hubspot", name: "HubSpot", category: "productivity", provider: "HUBSPOT",
    status: "IN_DEVELOPMENT", description: "Manage CRM contacts, companies, deals, tickets and supported sales workflows.",
    planAccess: personalFull,
    features: [read("hubspot.crm.read", "Search and read CRM records"), write("hubspot.contacts.manage", "Create and update contacts"), write("hubspot.deals.manage", "Create and update deals"), write("hubspot.tickets.manage", "Create and update tickets")]
  },
  {
    id: "moodle", name: "Moodle", category: "education", provider: "MOODLE",
    status: "COMING_SOON", description: "Access supported Moodle learning resources and activities.",
    planAccess: { STUDENT: "FULL", ONE: "FULL" }, organisationManaged: true,
    features: [read("moodle.read", "Read learning resources"), write("moodle.submit", "Submit supported activities")]
  },
  {
    id: "x", name: "X", category: "social", provider: "X",
    status: "AVAILABLE", description: "Read supported public X account information.",
    planAccess: {},
    features: [read("x.read", "Read supported account and post information")]
  },
  {
    id: "instagram", name: "Instagram", category: "social", provider: "INSTAGRAM",
    status: "AVAILABLE", description: "Read supported Instagram account information.",
    planAccess: {},
    features: [read("instagram.read", "Read supported account information")]
  },
  {
    id: "tiktok", name: "TikTok", category: "social", provider: "TIKTOK",
    status: "AVAILABLE", description: "Read supported TikTok account and video information.",
    planAccess: {},
    features: [read("tiktok.read", "Read supported account and video information")]
  },
  {
    id: "max_home", name: "MAX Home", category: "ecosystem", provider: "MAX",
    status: "AVAILABLE", description: "Core MAX Home family and device experiences remain free on every personal plan.",
    planAccess: { FREE: "FULL", STUDENT: "FULL", PLUS: "FULL", PRO: "FULL", ULTRA: "FULL", ONE: "FULL" },
    features: [read("home.read", "View MAX Home information"), write("home.manage", "Manage permitted home settings"), execute("devices.control", "Control supported connected devices")]
  },
  {
    id: "max_ai_schools", name: "MAX AI Schools", category: "education", provider: "MAX",
    status: "AVAILABLE", description: "Institutional features are controlled by school organisation subscription and member role.",
    planAccess: {}, organisationManaged: true,
    features: [read("school.read", "Access authorised school resources"), write("school.manage", "Manage authorised school resources")]
  }
];

export function getIntegrationDefinition(integrationId: string) {
  return INTEGRATION_CATALOG.find((integration) => integration.id === integrationId) ?? null;
}
