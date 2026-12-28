import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import { trelloApiService } from "../services/trelloApi.service";
import { ok } from "../utils/response";

const id = z.string().trim().min(6).max(64).regex(/^[A-Za-z0-9_-]+$/);
export const internalTrelloController = {
  async me(req: Request, res: Response, next: NextFunction) { try { return ok(res, { member: await trelloApiService.me(req.params.userId) }); } catch (e) { next(e); } },
  async boards(req: Request, res: Response, next: NextFunction) { try { const q=z.object({limit:z.coerce.number().int().min(1).max(100).optional()}).strict().parse(req.query); return ok(res,{boards:await trelloApiService.boards(req.params.userId,q.limit)}); } catch(e){next(e);} },
  async lists(req: Request, res: Response, next: NextFunction) { try { return ok(res,{lists:await trelloApiService.lists(req.params.userId,id.parse(req.params.boardId))}); } catch(e){next(e);} },
  async cards(req: Request, res: Response, next: NextFunction) { try { const q=z.object({limit:z.coerce.number().int().min(1).max(100).optional()}).strict().parse(req.query); return ok(res,{cards:await trelloApiService.cards(req.params.userId,id.parse(req.params.boardId),q.limit)}); } catch(e){next(e);} },
  async search(req: Request, res: Response, next: NextFunction) { try { const input=z.object({query:z.string().trim().min(2).max(200),limit:z.number().int().min(1).max(100).optional()}).strict().parse(req.body); return ok(res,{results:await trelloApiService.searchCards(req.params.userId,input.query,input.limit)}); } catch(e){next(e);} },
  async card(req: Request, res: Response, next: NextFunction) { try { return ok(res,{card:await trelloApiService.card(req.params.userId,id.parse(req.params.cardId))}); } catch(e){next(e);} },
  async createCard(req: Request, res: Response, next: NextFunction) { try { const input=z.object({idList:id,name:z.string().trim().min(1).max(500),desc:z.string().max(10000).optional(),due:z.string().trim().max(40).refine(v=>!Number.isNaN(Date.parse(v))).optional()}).strict().parse(req.body); return ok(res,{card:await trelloApiService.createCard(req.params.userId,input)},201); } catch(e){next(e);} },
  async updateCard(req: Request, res: Response, next: NextFunction) { try { const input=z.object({name:z.string().trim().min(1).max(500).optional(),desc:z.string().max(10000).optional(),idList:id.optional(),due:z.string().trim().max(40).refine(v=>!Number.isNaN(Date.parse(v))).nullable().optional(),dueComplete:z.boolean().optional()}).strict().refine(v=>Object.keys(v).length>0).parse(req.body); return ok(res,{card:await trelloApiService.updateCard(req.params.userId,id.parse(req.params.cardId),input)}); } catch(e){next(e);} },
  async comment(req: Request, res: Response, next: NextFunction) { try { const input=z.object({text:z.string().trim().min(1).max(10000)}).strict().parse(req.body); return ok(res,{action:await trelloApiService.comment(req.params.userId,id.parse(req.params.cardId),input.text)},201); } catch(e){next(e);} },
  async archive(req: Request, res: Response, next: NextFunction) { try { return ok(res,{card:await trelloApiService.archive(req.params.userId,id.parse(req.params.cardId))}); } catch(e){next(e);} }
};
