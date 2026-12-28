import { integrationEntitlementService } from "./integrationEntitlement.service";
import { trelloService } from "./trello.service";
import { AppError } from "../utils/AppError";

function safeId(value: string) {
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(value)) throw AppError.badRequest("A valid Trello resource ID is required.", "TRELLO_INPUT_INVALID");
  return encodeURIComponent(value);
}

export const trelloApiService = {
  async me(userId: string) {
    await integrationEntitlementService.authorize(userId, "trello", "READ");
    return trelloService.apiRequest(userId, "/members/me?fields=id,fullName,username,url");
  },
  async boards(userId: string, limit = 50) {
    await integrationEntitlementService.authorize(userId, "trello", "READ");
    return trelloService.apiRequest(userId, "/members/me/boards?filter=open&fields=id,name,desc,url,closed,dateLastActivity&lists=none&limit=" + Math.min(100, Math.max(1, limit)));
  },
  async lists(userId: string, boardId: string) {
    await integrationEntitlementService.authorize(userId, "trello", "READ");
    return trelloService.apiRequest(userId, "/boards/" + safeId(boardId) + "/lists?filter=open&fields=id,name,closed,pos");
  },
  async cards(userId: string, boardId: string, limit = 100) {
    await integrationEntitlementService.authorize(userId, "trello", "READ");
    return trelloService.apiRequest(userId, "/boards/" + safeId(boardId) + "/cards?filter=open&fields=id,name,desc,idList,idBoard,due,dueComplete,url,closed&limit=" + Math.min(100, Math.max(1, limit)));
  },
  async searchCards(userId: string, query: string, limit = 50) {
    await integrationEntitlementService.authorize(userId, "trello", "READ");
    const params = new URLSearchParams({ query: query.trim(), modelTypes: "cards", cards_limit: String(Math.min(100, Math.max(1, limit))), card_fields: "id,name,desc,idList,idBoard,due,dueComplete,url,closed" });
    return trelloService.apiRequest(userId, "/search?" + params.toString());
  },
  async card(userId: string, cardId: string) {
    await integrationEntitlementService.authorize(userId, "trello", "READ");
    return trelloService.apiRequest(userId, "/cards/" + safeId(cardId) + "?fields=id,name,desc,idList,idBoard,due,dueComplete,url,closed");
  },
  async createCard(userId: string, input: { idList: string; name: string; desc?: string; due?: string }) {
    await integrationEntitlementService.authorize(userId, "trello", "WRITE");
    if (input.name.length > 500 || (input.desc?.length || 0) > 10000) throw AppError.badRequest("Trello card text exceeds the allowed length.", "TRELLO_INPUT_INVALID");
    return trelloService.apiRequest(userId, "/cards", "POST", { idList: safeId(input.idList), name: input.name.trim(), desc: input.desc, due: input.due });
  },
  async updateCard(userId: string, cardId: string, input: { name?: string; desc?: string; idList?: string; due?: string | null; dueComplete?: boolean }) {
    await integrationEntitlementService.authorize(userId, "trello", "WRITE");
    if (input.name !== undefined && (!input.name.trim() || input.name.length > 500)) throw AppError.badRequest("Card name is invalid.", "TRELLO_INPUT_INVALID");
    if (input.desc !== undefined && input.desc.length > 10000) throw AppError.badRequest("Card description is too long.", "TRELLO_INPUT_INVALID");
    return trelloService.apiRequest(userId, "/cards/" + safeId(cardId), "PUT", { ...input, due: input.due === null ? "" : input.due, idList: input.idList ? safeId(input.idList) : undefined });
  },
  async comment(userId: string, cardId: string, text: string) {
    await integrationEntitlementService.authorize(userId, "trello", "WRITE");
    if (!text.trim() || text.length > 10000) throw AppError.badRequest("Comment text is invalid.", "TRELLO_INPUT_INVALID");
    return trelloService.apiRequest(userId, "/cards/" + safeId(cardId) + "/actions/comments", "POST", { text: text.trim() });
  },
  async archive(userId: string, cardId: string) {
    await integrationEntitlementService.authorize(userId, "trello", "EXECUTE");
    return trelloService.apiRequest(userId, "/cards/" + safeId(cardId), "PUT", { closed: true });
  }
};
