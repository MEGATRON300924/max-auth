export const MAX_PLAN_CATALOG = {
  FREE: {
    code: "FREE", name: "MAX Free", monthly: { NGN: 0, USD: 0 },
    limits: { messagesPerConversation: 50, storageBytes: 500 * 1024 * 1024, uploadsPerDay: 5, maxFileBytes: 25 * 1024 * 1024, activeProjects: 3 },
    features: ["MAX Chat", "MAX Desktop", "Basic MAX Home"]
  },
  STUDENT: {
    code: "STUDENT", name: "MAX Student", monthly: { NGN: 1000, USD: 2.99 },
    limits: { messagesPerConversation: 1000, storageBytes: 20 * 1024 ** 3, uploadsPerDay: 20, maxFileBytes: 25 * 1024 * 1024, activeProjects: 20 },
    features: ["Student workspace", "Learning features", "MAX Chat", "MAX Desktop"]
  },
  PLUS: {
    code: "PLUS", name: "MAX Plus", monthly: { NGN: 2500, USD: 4.99 },
    limits: { messagesPerConversation: 150, storageBytes: 10 * 1024 ** 3, uploadsPerDay: 25, maxFileBytes: 100 * 1024 * 1024, activeProjects: 10 },
    features: ["Expanded MAX Home", "MAX Chat", "MAX Desktop"]
  },
  PRO: {
    code: "PRO", name: "MAX Pro", monthly: { NGN: 5000, USD: 9.99 },
    limits: { messagesPerConversation: 400, storageBytes: 100 * 1024 ** 3, uploadsPerDay: 50, maxFileBytes: 250 * 1024 * 1024, activeProjects: 30 },
    features: ["Advanced MAX Home", "Professional AI usage", "MAX Chat", "MAX Desktop"]
  },
  ULTRA: {
    code: "ULTRA", name: "MAX Ultra", monthly: { NGN: 10000, USD: 19.99 },
    limits: { messagesPerConversation: 1000, storageBytes: 500 * 1024 ** 3, uploadsPerDay: 100, maxFileBytes: 500 * 1024 * 1024, activeProjects: 100 },
    features: ["Premium MAX Home", "High-volume AI usage", "MAX Chat", "MAX Desktop"]
  },
  ONE: {
    code: "ONE", name: "MAX One", monthly: { NGN: 15000, USD: 24.99 },
    limits: { messagesPerConversation: 1500, storageBytes: 1024 ** 4, uploadsPerDay: 100, maxFileBytes: 500 * 1024 * 1024, activeProjects: 100 },
    features: ["Full eligible MAX ecosystem", "MAX Student premium", "MAX Home premium", "MAX Cloud premium", "MAX Desktop premium"]
  }
} as const;

export type MaxPaidPlanCode = Exclude<keyof typeof MAX_PLAN_CATALOG, "FREE">;
