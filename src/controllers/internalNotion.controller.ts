import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import { notionService } from "../services/notion.service";
import { ok } from "../utils/response";

const searchSchema = z.object({
  query: z.string().trim().max(200).optional(),
  page_size: z.coerce.number().int().min(1).max(100).optional(),
  start_cursor: z.string().trim().max(500).optional(),
}).strict();

const paginationSchema = z.object({
  page_size: z.coerce.number().int().min(1).max(100).optional(),
  start_cursor: z.string().trim().max(500).optional(),
}).strict();

const dataSourceQuerySchema = z.object({
  page_size: z.number().int().min(1).max(100).optional(),
  start_cursor: z.string().trim().max(500).optional(),
  filter: z.record(z.string(), z.unknown()).optional(),
  sorts: z.array(z.record(z.string(), z.unknown())).max(10).optional(),
}).strict();

const createPageSchema = z.object({
  parent: z.record(z.string(), z.unknown()),
  properties: z.record(z.string(), z.unknown()),
  children: z.array(z.record(z.string(), z.unknown())).max(100).optional(),
  icon: z.record(z.string(), z.unknown()).optional(),
  cover: z.record(z.string(), z.unknown()).optional(),
}).strict();

const appendBlocksSchema = z.object({
  children: z.array(z.record(z.string(), z.unknown())).min(1).max(100),
}).strict();

const updateBlockSchema = z.record(z.string(), z.unknown()).refine((value) => Object.keys(value).length > 0, {
  message: "At least one block field is required."
});

const updatePageSchema = z.object({
  properties: z.record(z.string(), z.unknown()).optional(),
  archived: z.boolean().optional(),
  in_trash: z.boolean().optional(),
  icon: z.record(z.string(), z.unknown()).optional(),
  cover: z.record(z.string(), z.unknown()).optional(),
}).strict().refine((value) => Object.keys(value).length > 0, { message: "At least one page field is required." });

export const internalNotionController = {
  async me(req: Request, res: Response, next: NextFunction) {
    try { return ok(res, { user: await notionService.me(req.params.userId) }); }
    catch (error) { next(error); }
  },
  async search(req: Request, res: Response, next: NextFunction) {
    try {
      const input = searchSchema.parse(req.body || {});
      return ok(res, { result: await notionService.search(req.params.userId, input) });
    } catch (error) { next(error); }
  },
  async page(req: Request, res: Response, next: NextFunction) {
    try { return ok(res, { page: await notionService.retrievePage(req.params.userId, req.params.pageId) }); }
    catch (error) { next(error); }
  },
  async blockChildren(req: Request, res: Response, next: NextFunction) {
    try {
      const input = paginationSchema.parse(req.query);
      return ok(res, { result: await notionService.blockChildren(req.params.userId, req.params.blockId, input) });
    } catch (error) { next(error); }
  },
  async createPage(req: Request, res: Response, next: NextFunction) {
    try {
      const input = createPageSchema.parse(req.body);
      return ok(res, { page: await notionService.createPage(req.params.userId, input) }, 201);
    } catch (error) { next(error); }
  },
  async updatePage(req: Request, res: Response, next: NextFunction) {
    try {
      const input = updatePageSchema.parse(req.body);
      return ok(res, { page: await notionService.updatePage(req.params.userId, req.params.pageId, input) });
    } catch (error) { next(error); }
  },
  async appendBlockChildren(req: Request, res: Response, next: NextFunction) {
    try {
      const input = appendBlocksSchema.parse(req.body);
      return ok(res, { result: await notionService.appendBlockChildren(req.params.userId, req.params.blockId, input) });
    } catch (error) { next(error); }
  },
  async updateBlock(req: Request, res: Response, next: NextFunction) {
    try {
      const input = updateBlockSchema.parse(req.body);
      return ok(res, { block: await notionService.updateBlock(req.params.userId, req.params.blockId, input) });
    } catch (error) { next(error); }
  },
  async queryDataSource(req: Request, res: Response, next: NextFunction) {
    try {
      const input = dataSourceQuerySchema.parse(req.body || {});
      return ok(res, { result: await notionService.queryDataSource(req.params.userId, req.params.dataSourceId, input) });
    } catch (error) { next(error); }
  },
};
