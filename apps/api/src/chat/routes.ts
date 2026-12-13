import type { ChatMessage, ChatProvider, ProviderName } from '@sealdoc/ai';
import { decryptText, wipe } from '@sealdoc/crypto';
import {
  ObjectId,
  type AiModelDoc,
  type ConversationDoc,
  type EditProposal,
  type MessageDoc,
  type UserScope,
  type WithId,
} from '@sealdoc/db';
import { CHAT_SCOPE_MAX_DOCUMENTS, MAX_QUOTE_CHARS } from '@sealdoc/shared';
import { readVersionText } from '@sealdoc/storage';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { authOf, requireAuth } from '../auth/middleware';
import type { AppContext } from '../context';
import {
  creditCost,
  defaultModel,
  releaseCredits,
  reserveCredits,
  settleCredits,
} from '../credits/ledger';
import { documentKey, documentView, keysFor, type UserKeys } from '../documents/keys';
import { createVersion } from '../documents/versions';
import { HttpError, parse } from '../http/errors';
import { applyChanges, EditError, type Change } from './edits';
import { aiFailure } from './failures';
import {
  checkCitations,
  estimateTokens,
  PROPOSE_EDIT,
  cleanTitle,
  summaryPrompt,
  systemPrompt,
  titlePrompt,
  withQuote,
} from './prompt';
import { markIndexing, retrieve, type ScopeDoc } from './retrieval';
import {
  conversationView,
  messageField,
  messageView,
  openChanges,
  openQuote,
  sealChanges,
  sealText,
} from './store';

const hexId = z.string().regex(/^[0-9a-f]{24}$/);
/** Most output tokens one answer may use; the reservation assumes all of them. */
const MAX_OUTPUT_TOKENS = 2000;
/** Recent messages sent word for word; older ones are folded into the rolling summary. */
const RECENT_MESSAGES = 8;
/** Summarise once this many older messages are not yet in the summary. */
const SUMMARY_EVERY = 8;
const SUMMARY_OUTPUT_TOKENS = 400;

const newConversation = z
  .object({
    documentIds: z.array(hexId).min(1).max(CHAT_SCOPE_MAX_DOCUMENTS).optional(),
    folderId: hexId.optional(),
    includeSubfolders: z.boolean().default(true),
    origin: z.enum(['chat_page', 'document_panel']).default('chat_page'),
  })
  .strict()
  .refine((b) => Boolean(b.documentIds) !== Boolean(b.folderId), {
    message: 'give documentIds or folderId',
  });

const newMessage = z
  .object({
    content: z.string().trim().min(1).max(8000),
    mentionedDocumentIds: z.array(hexId).max(CHAT_SCOPE_MAX_DOCUMENTS).default([]),
    /** Text the user selected in a document, to ask about it. */
    quote: z
      .object({ documentId: hexId, text: z.string().trim().min(1).max(MAX_QUOTE_CHARS) })
      .strict()
      .optional(),
  })
  .strict();

function idOf(value: unknown): ObjectId {
  if (typeof value !== 'string' || !/^[0-9a-f]{24}$/.test(value))
    throw new HttpError(404, 'not_found');
  return new ObjectId(value);
}

function providerName(model: AiModelDoc): ProviderName | null {
  return model.provider === 'gemini' ? null : model.provider;
}

/** Folder ids under a folder (itself included), breadth first. */
async function folderTree(scope: UserScope, root: ObjectId, deep: boolean): Promise<ObjectId[]> {
  const out = [root];
  if (!deep) return out;
  let frontier = [root];
  for (let depth = 0; depth < 10 && frontier.length; depth++) {
    const kids = await scope.folders
      .find({ parentId: { $in: frontier } }, { projection: { _id: 1 } })
      .toArray();
    frontier = kids.map((k) => k._id);
    out.push(...frontier);
  }
  return out;
}

/** The documents a chat may read right now: in scope, not deleted, and processed. */
async function scopeDocs(
  scope: UserScope,
  keys: UserKeys,
  conv: Pick<ConversationDoc, 'scope'>,
): Promise<ScopeDoc[]> {
  const filter: Record<string, unknown> = { deletedAt: null, status: 'ready', replaces: null };
  if (conv.scope.kind === 'folder' && conv.scope.folderId) {
    filter.folderId = {
      $in: await folderTree(scope, conv.scope.folderId, conv.scope.includeSubfolders),
    };
  } else {
    filter._id = { $in: conv.scope.documentIds };
  }
  const docs = await scope.documents
    .find(filter, { sort: { createdAt: 1 }, limit: CHAT_SCOPE_MAX_DOCUMENTS + 1 })
    .toArray();
  if (docs.length > CHAT_SCOPE_MAX_DOCUMENTS) {
    throw new HttpError(409, 'scope_too_large', { max: CHAT_SCOPE_MAX_DOCUMENTS });
  }
  return docs.map((doc, i) => ({
    doc,
    title: documentView(keys, doc).title,
    label: `D${i + 1}`,
    dek: documentKey(keys, doc),
  }));
}

/**
 * The conversation so far as the model sees it: for each question, only the newest
 * answer (a regenerated answer replaces the one it came from).
 */
function threadOf(key: Buffer, rows: WithId<MessageDoc>[]): { id: ObjectId; msg: ChatMessage }[] {
  const replaced = new Set(
    rows.flatMap((m) => (m.regeneratedFromId ? [m.regeneratedFromId.toHexString()] : [])),
  );
  return rows
    .filter((m) => m.status === 'complete' && !replaced.has(m._id.toHexString()))
    .map((m) => ({
      id: m._id,
      msg: {
        role: m.role,
        content: withQuote(
          decryptText(key, m.contentEnc, messageField(m._id, 'contentEnc')),
          m.quote ? { text: openQuote(key, m) ?? '' } : null,
        ),
      },
    }));
}

function sse(res: Response, event: string, data: unknown) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

const proposalArgs = z.object({
  document: z.string(),
  summary: z.string().max(500).default(''),
  changes: z
    .array(z.object({ before: z.string().min(1).max(20_000), after: z.string().max(20_000) }))
    .min(1)
    .max(20),
});

interface AnswerInput {
  conv: WithId<ConversationDoc>;
  /** The question being answered. */
  question: {
    id: ObjectId;
    content: string;
    mentioned: ObjectId[];
    quote: { documentId: ObjectId; text: string } | null;
  };
  /** Earlier messages, oldest first, not including the question. */
  history: { id: ObjectId; msg: ChatMessage }[];
  model: AiModelDoc;
  provider: ChatProvider;
  docs: ScopeDoc[];
  keys: UserKeys;
  regeneratedFromId: ObjectId | null;
  variant: number;
  /** First question of the chat: ask the model for a title alongside the answer. */
  nameIt: boolean;
}

const TITLE_OUTPUT_TOKENS = 24;

/**
 * Asks the model for a short chat title from the first question. Never throws: any
 * failure (or 15 s without an answer) leaves the placeholder title in place.
 */
async function makeTitle(
  provider: ChatProvider,
  model: string,
  question: string,
  signal: AbortSignal,
): Promise<{ title: string; inputTokens: number; outputTokens: number } | null> {
  try {
    const p = titlePrompt(question);
    let text = '';
    let inputTokens = 0;
    let outputTokens = 0;
    for await (const ev of provider.chat({
      model,
      ...p,
      purpose: 'title',
      maxOutputTokens: TITLE_OUTPUT_TOKENS,
      signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    })) {
      if (ev.type === 'text') text += ev.delta;
      if (ev.type === 'usage') {
        inputTokens += ev.inputTokens;
        outputTokens += ev.outputTokens;
      }
    }
    const title = cleanTitle(text);
    return title ? { title, inputTokens, outputTokens } : null;
  } catch {
    return null;
  }
}

/**
 * Streams one answer as server-sent events: `start`, `delta` (text), `proposal`, then
 * `done` with the checked text and citations, or `error`. Credits are reserved before the
 * call and settled with the real usage after it.
 */
async function streamAnswer(ctx: AppContext, req: Request, res: Response, input: AnswerInput) {
  const auth = authOf(req);
  const { conv, model, provider, docs, keys } = input;

  // Rolling summary: fold older messages into it once enough have piled up.
  let summary = conv.summaryEnc
    ? decryptText(keys.fields, conv.summaryEnc, {
        collection: 'conversations',
        id: conv._id.toHexString(),
        field: 'summaryEnc',
      })
    : null;
  const recent = input.history.slice(-RECENT_MESSAGES);
  const older = input.history.slice(0, -RECENT_MESSAGES);
  const through = conv.summaryThroughMessageId?.toHexString();
  const throughAt = through ? older.findIndex((m) => m.id.toHexString() === through) : -1;
  const unsummarised = older.slice(throughAt + 1);
  const needSummary = unsummarised.length >= SUMMARY_EVERY;

  // A selected passage steers retrieval: search with it and the question together, and
  // always include passages from the document it came from.
  const { quote } = input.question;
  const queryText = quote ? `${quote.text}\n\n${input.question.content}` : input.question.content;
  const mentionedIds = quote
    ? [...input.question.mentioned.filter((id) => !id.equals(quote.documentId)), quote.documentId]
    : input.question.mentioned;
  const quotedDoc = quote ? docs.find((d) => d.doc._id.equals(quote.documentId)) : undefined;

  let queryEmbedding: Float32Array | null;
  try {
    queryEmbedding = (await ctx.ai.embeddings.embed([queryText]))[0] ?? null;
  } catch (err) {
    const failure = aiFailure(err);
    ctx.log.warn('question embedding failed', { ...failure.log, reason: failure.code });
    throw new HttpError(503, failure.code);
  }
  await markIndexing(auth.scope, docs);
  const sources = await retrieve(
    auth.scope,
    keys.blind,
    docs,
    { text: queryText, embedding: queryEmbedding },
    { mentioned: mentionedIds },
  );

  const messages: ChatMessage[] = [
    ...recent.map((m) => m.msg),
    {
      role: 'user',
      content: withQuote(
        input.question.content,
        quote && {
          text: quote.text,
          ...(quotedDoc ? { from: `${quotedDoc.label} "${quotedDoc.title}"` } : {}),
        },
      ),
    },
  ];
  let system = systemPrompt(docs, sources, summary);
  const promptTokens = estimateTokens(system, messages);
  if (promptTokens > model.contextWindow - MAX_OUTPUT_TOKENS)
    throw new HttpError(413, 'question_too_long');
  const reserved =
    creditCost(model, promptTokens, MAX_OUTPUT_TOKENS) +
    (needSummary
      ? creditCost(
          model,
          estimateTokens(
            '',
            unsummarised.map((m) => m.msg),
          ),
          SUMMARY_OUTPUT_TOKENS,
        )
      : 0);
  await reserveCredits(ctx.mongo, auth.userId, reserved);

  const assistantId = new ObjectId();
  const now = new Date();
  await auth.scope.messages.insertOne({
    _id: assistantId,
    conversationId: conv._id,
    role: 'assistant',
    contentEnc: sealText(keys.fields, assistantId, 'contentEnc', '', 'm'),
    mentionedDocumentIds: [],
    citations: [],
    proposal: null,
    provider: model.provider,
    model: model._id,
    regeneratedFromId: input.regeneratedFromId,
    variant: input.variant,
    usage: null,
    creditsCharged: 0,
    status: 'streaming',
    createdAt: now,
  });

  res.status(200).set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();
  sse(res, 'start', {
    questionId: input.question.id.toHexString(),
    messageId: assistantId.toHexString(),
  });

  const abort = new AbortController();
  res.on('close', () => {
    if (!res.writableFinished) abort.abort();
  });
  // The title is made alongside the answer, so it adds almost no waiting.
  const titling = input.nameIt
    ? makeTitle(provider, model._id, input.question.content, abort.signal)
    : null;

  let inputTokens = 0;
  let outputTokens = 0;
  let cachedTokens = 0;
  let text = '';
  let proposal: EditProposal | null = null;
  let summaryUpdate: { text: string; through: ObjectId } | null = null;
  try {
    if (needSummary) {
      const p = summaryPrompt(
        summary,
        unsummarised.map((m) => m.msg),
      );
      let s = '';
      for await (const ev of provider.chat({
        model: model._id,
        ...p,
        maxOutputTokens: SUMMARY_OUTPUT_TOKENS,
        signal: abort.signal,
      })) {
        if (ev.type === 'text') s += ev.delta;
        if (ev.type === 'usage') {
          inputTokens += ev.inputTokens;
          outputTokens += ev.outputTokens;
        }
      }
      const last = unsummarised.at(-1);
      if (s.trim() && last) {
        summary = s.trim();
        summaryUpdate = { text: summary, through: last.id };
        system = systemPrompt(docs, sources, summary);
      }
    }

    for await (const ev of provider.chat({
      model: model._id,
      system,
      messages,
      tools: [PROPOSE_EDIT],
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      signal: abort.signal,
    })) {
      if (ev.type === 'text') {
        text += ev.delta;
        sse(res, 'delta', { text: ev.delta });
      } else if (ev.type === 'usage') {
        inputTokens += ev.inputTokens;
        outputTokens += ev.outputTokens;
        cachedTokens += ev.cachedTokens;
      } else if (ev.name === PROPOSE_EDIT.name && !proposal) {
        proposal = await checkProposal(ctx, auth.scope, docs, assistantId, keys, ev.arguments);
        if (proposal)
          sse(res, 'proposal', { targetDocumentId: proposal.targetDocumentId.toHexString() });
        else sse(res, 'notice', { code: 'proposal_invalid' });
      }
    }
  } catch (err) {
    const aborted = abort.signal.aborted;
    // Charge for what was produced, if anything; free the rest.
    const used =
      inputTokens || outputTokens
        ? creditCost(model, inputTokens, outputTokens)
        : aborted && text
          ? creditCost(model, promptTokens, Math.ceil(text.length / 4))
          : 0;
    if (used > 0) {
      await settleCredits(ctx.mongo, {
        userId: auth.userId,
        reserved,
        cost: used,
        idempotencyKey: `message:${assistantId.toHexString()}`,
        ref: { kind: 'message', id: assistantId },
        model: model._id,
        tokens: {
          input: inputTokens || promptTokens,
          output: outputTokens || Math.ceil(text.length / 4),
        },
        multiplier: model.multiplier,
      });
    } else {
      await releaseCredits(ctx.mongo, auth.userId, reserved);
    }
    await auth.scope.messages.updateOne(
      { _id: assistantId },
      {
        $set: {
          status: 'failed',
          contentEnc: sealText(keys.fields, assistantId, 'contentEnc', text, 'm'),
          creditsCharged: used,
        },
      },
    );
    const failure = aiFailure(err);
    ctx.log.warn('chat failed', {
      ...failure.log,
      model: model._id,
      aborted,
      reason: failure.code,
    });
    if (!aborted) {
      sse(res, 'error', { code: failure.code });
      res.end();
    }
    return;
  }

  // Usage the provider did not report is estimated, so no answer is free by accident.
  if (!inputTokens) inputTokens = promptTokens;
  if (!outputTokens) outputTokens = Math.ceil(text.length / 4);
  const named = titling ? await titling : null;
  if (named) {
    inputTokens += named.inputTokens;
    outputTokens += named.outputTokens;
  }
  const checked = checkCitations(text, sources);
  const charged =
    (await settleCredits(ctx.mongo, {
      userId: auth.userId,
      reserved,
      cost: creditCost(model, inputTokens, outputTokens),
      idempotencyKey: `message:${assistantId.toHexString()}`,
      ref: { kind: 'message', id: assistantId },
      model: model._id,
      tokens: { input: inputTokens, output: outputTokens },
      multiplier: model.multiplier,
    })) ?? 0;

  await auth.scope.messages.updateOne(
    { _id: assistantId },
    {
      $set: {
        contentEnc: sealText(keys.fields, assistantId, 'contentEnc', checked.text, 'm'),
        citations: checked.citations,
        proposal,
        usage: { inputTokens, outputTokens, cachedTokens },
        creditsCharged: charged,
        status: 'complete',
      },
    },
  );
  const convSet: Record<string, unknown> = { lastMessageAt: new Date() };
  if (named) convSet.titleEnc = sealText(keys.fields, conv._id, 'titleEnc', named.title, 'c');
  if (summaryUpdate) {
    convSet.summaryEnc = sealText(keys.fields, conv._id, 'summaryEnc', summaryUpdate.text, 'c');
    convSet.summaryThroughMessageId = summaryUpdate.through;
  }
  await auth.scope.conversations.updateOne(
    { _id: conv._id },
    { $set: convSet, $inc: { messageCount: 1 } },
  );

  const stored = await auth.scope.messages.findOne({ _id: assistantId });
  const versions = new Map(
    docs.map((d) => [d.doc._id.toHexString(), d.doc.currentVersionId?.toHexString() ?? null]),
  );
  sse(res, 'done', { message: stored ? messageView(keys.fields, stored, versions) : null });
  res.end();
}

/** Validates a propose_edit call against the document's current text. Null when it cannot apply. */
async function checkProposal(
  ctx: AppContext,
  scope: UserScope,
  docs: ScopeDoc[],
  messageId: ObjectId,
  keys: UserKeys,
  rawArgs: string,
): Promise<EditProposal | null> {
  let args;
  try {
    args = proposalArgs.parse(JSON.parse(rawArgs));
  } catch {
    return null;
  }
  const target = docs.find((d) => d.label === args.document);
  if (!target?.doc.currentVersionId) return null;
  const version = await scope.documentVersions.findOne({ _id: target.doc.currentVersionId });
  if (!version) return null;
  const current = await readVersionText(ctx.mongo.db, version, target.dek);
  try {
    applyChanges(current, args.changes);
  } catch (err) {
    if (err instanceof EditError) return null;
    throw err;
  }
  return {
    targetDocumentId: target.doc._id,
    baseVersionId: version._id,
    changesEnc: sealChanges(keys.fields, messageId, args.changes),
    status: 'pending',
    resultVersionId: null,
    decidedAt: null,
  };
}

export function chatRoutes(ctx: AppContext): Router {
  const router = Router();
  router.use(requireAuth(ctx));

  const loadConversation = async (scope: UserScope, id: unknown) => {
    const conv = await scope.conversations.findOne({ _id: idOf(id), deletedAt: null });
    if (!conv) throw new HttpError(404, 'not_found');
    return conv;
  };

  /** Every answer uses the model the admin set as default; users do not choose. */
  const pickModel = async () => {
    const model = await defaultModel(ctx.mongo);
    const name = providerName(model);
    const provider = name ? ctx.ai.chat(name) : null;
    if (!provider) throw new HttpError(503, 'model_unavailable', { model: model._id });
    return { model, provider };
  };

  router.get('/', async (req, res) => {
    const auth = authOf(req);
    const keys = await keysFor(ctx, auth.userId);
    const filter: Record<string, unknown> = { deletedAt: null };
    if (typeof req.query.documentId === 'string')
      filter['scope.documentIds'] = idOf(req.query.documentId);
    const rows = await auth.scope.conversations
      .find(filter, { sort: { lastMessageAt: -1, createdAt: -1 }, limit: 100 })
      .toArray();
    res.json({ conversations: rows.map((c) => conversationView(keys.fields, c)) });
  });

  router.post('/', async (req, res) => {
    const auth = authOf(req);
    const body = parse(newConversation, req.body);
    const keys = await keysFor(ctx, auth.userId);
    let documentIds: ObjectId[] = [];
    let folderId: ObjectId | null = null;
    if (body.documentIds) {
      documentIds = [...new Set(body.documentIds)].map((id) => new ObjectId(id));
      const found = await auth.scope.documents.countDocuments({
        _id: { $in: documentIds },
        deletedAt: null,
      });
      if (found !== documentIds.length) throw new HttpError(404, 'document_not_found');
    } else if (body.folderId) {
      folderId = new ObjectId(body.folderId);
      if (!(await auth.scope.folders.findOne({ _id: folderId })))
        throw new HttpError(404, 'folder_not_found');
    }
    const conv: WithId<ConversationDoc> = {
      _id: new ObjectId(),
      userId: auth.userId,
      scope: {
        kind: folderId ? 'folder' : 'documents',
        documentIds,
        folderId,
        includeSubfolders: body.includeSubfolders,
      },
      origin: body.origin,
      titleEnc: null,
      summaryEnc: null,
      summaryThroughMessageId: null,
      messageCount: 0,
      lastMessageAt: null,
      deletedAt: null,
      createdAt: new Date(),
    };
    // A folder scope must fit the cap now, too.
    await scopeDocs(auth.scope, keys, conv).then((d) => d.forEach((x) => wipe(x.dek)));
    // The scoped collection stamps the owner itself.
    const row: Omit<ConversationDoc, 'userId'> = { ...conv };
    delete (row as Partial<ConversationDoc>).userId;
    await auth.scope.conversations.insertOne(row);
    res.status(201).json({ conversation: conversationView(keys.fields, conv) });
  });

  router.get('/:id', async (req, res) => {
    const auth = authOf(req);
    const conv = await loadConversation(auth.scope, req.params.id);
    const keys = await keysFor(ctx, auth.userId);
    const rows = await auth.scope.messages
      .find({ conversationId: conv._id }, { sort: { createdAt: 1 }, limit: 1000 })
      .toArray();
    const targets = [
      ...new Set(
        rows.flatMap((m) => (m.proposal ? [m.proposal.targetDocumentId.toHexString()] : [])),
      ),
    ];
    const docs = await auth.scope.documents
      .find(
        { _id: { $in: targets.map((t) => new ObjectId(t)) } },
        { projection: { currentVersionId: 1, deletedAt: 1 } },
      )
      .toArray();
    const versions = new Map(
      docs.map((d) => [
        d._id.toHexString(),
        d.deletedAt ? null : (d.currentVersionId?.toHexString() ?? null),
      ]),
    );
    res.json({
      conversation: conversationView(keys.fields, conv),
      messages: rows.map((m) => messageView(keys.fields, m, versions)),
    });
  });

  router.delete('/:id', async (req, res) => {
    const auth = authOf(req);
    const conv = await loadConversation(auth.scope, req.params.id);
    await auth.scope.messages.deleteMany({ conversationId: conv._id });
    await auth.scope.conversations.deleteOne({ _id: conv._id });
    res.json({ deleted: true });
  });

  /** Ask a question. The answer streams back as server-sent events. */
  router.post('/:id/messages', async (req, res) => {
    const auth = authOf(req);
    const conv = await loadConversation(auth.scope, req.params.id);
    const body = parse(newMessage, req.body);
    const { model, provider } = await pickModel();
    const keys = await keysFor(ctx, auth.userId);
    const docs = await scopeDocs(auth.scope, keys, conv);
    try {
      if (docs.length === 0) throw new HttpError(409, 'no_ready_documents');
      const inScope = new Set(docs.map((d) => d.doc._id.toHexString()));
      const mentioned = [...new Set(body.mentionedDocumentIds)];
      // A document outside the chat's scope can never be pulled in, even by naming it.
      if (!mentioned.every((m) => inScope.has(m))) throw new HttpError(400, 'mention_out_of_scope');
      if (body.quote && !inScope.has(body.quote.documentId))
        throw new HttpError(400, 'quote_out_of_scope');
      const quote = body.quote
        ? { documentId: new ObjectId(body.quote.documentId), text: body.quote.text }
        : null;

      const rows = await auth.scope.messages
        .find({ conversationId: conv._id }, { sort: { createdAt: 1 } })
        .toArray();
      const history = threadOf(keys.fields, rows);

      const questionId = new ObjectId();
      await auth.scope.messages.insertOne({
        _id: questionId,
        conversationId: conv._id,
        role: 'user',
        contentEnc: sealText(keys.fields, questionId, 'contentEnc', body.content, 'm'),
        mentionedDocumentIds: mentioned.map((m) => new ObjectId(m)),
        quote: quote && {
          documentId: quote.documentId,
          textEnc: sealText(keys.fields, questionId, 'quote.textEnc', quote.text, 'm'),
        },
        citations: [],
        proposal: null,
        provider: null,
        model: null,
        regeneratedFromId: null,
        variant: 1,
        usage: null,
        creditsCharged: 0,
        status: 'complete',
        createdAt: new Date(),
      });
      const set: Record<string, unknown> = { lastMessageAt: new Date() };
      if (!conv.titleEnc)
        set.titleEnc = sealText(keys.fields, conv._id, 'titleEnc', body.content.slice(0, 80), 'c');
      await auth.scope.conversations.updateOne(
        { _id: conv._id },
        { $set: set, $inc: { messageCount: 1 } },
      );

      try {
        await streamAnswer(ctx, req, res, {
          conv,
          question: {
            id: questionId,
            content: body.content,
            mentioned: mentioned.map((m) => new ObjectId(m)),
            quote,
          },
          history,
          model,
          provider,
          docs,
          keys,
          regeneratedFromId: null,
          variant: 1,
          nameIt: !conv.titleEnc,
        });
      } catch (err) {
        // Nothing was streamed (e.g. too few credits): take the question back out.
        if (!res.headersSent) {
          await auth.scope.messages.deleteOne({ _id: questionId });
          await auth.scope.conversations.updateOne(
            { _id: conv._id },
            { $inc: { messageCount: -1 } },
          );
        }
        throw err;
      }
    } finally {
      docs.forEach((d) => wipe(d.dek));
    }
  });

  /** A new answer to the same question, from the current default model. */
  router.post('/:id/messages/:messageId/regenerate', async (req, res) => {
    const auth = authOf(req);
    const conv = await loadConversation(auth.scope, req.params.id);
    parse(z.object({}).strict(), req.body ?? {});
    const original = await auth.scope.messages.findOne({
      _id: idOf(req.params.messageId),
      conversationId: conv._id,
      role: 'assistant',
    });
    if (!original) throw new HttpError(404, 'not_found');
    const { model, provider } = await pickModel();
    const keys = await keysFor(ctx, auth.userId);
    const docs = await scopeDocs(auth.scope, keys, conv);
    try {
      if (docs.length === 0) throw new HttpError(409, 'no_ready_documents');
      const rows = await auth.scope.messages
        .find({ conversationId: conv._id }, { sort: { createdAt: 1 } })
        .toArray();
      const before = rows.filter(
        (m) => m.createdAt <= original.createdAt && !m._id.equals(original._id),
      );
      const question = [...before].reverse().find((m) => m.role === 'user');
      if (!question) throw new HttpError(409, 'no_question');
      const history = threadOf(
        keys.fields,
        before.filter((m) => m.createdAt < question.createdAt),
      );
      const root = original.regeneratedFromId ?? original._id;
      const variants = rows.filter(
        (m) => m._id.equals(root) || m.regeneratedFromId?.equals(root),
      ).length;
      await streamAnswer(ctx, req, res, {
        conv,
        question: {
          id: question._id,
          content: decryptText(
            keys.fields,
            question.contentEnc,
            messageField(question._id, 'contentEnc'),
          ),
          mentioned: question.mentionedDocumentIds,
          quote: question.quote
            ? {
                documentId: question.quote.documentId,
                text: openQuote(keys.fields, question) ?? '',
              }
            : null,
        },
        history,
        model,
        provider,
        docs,
        keys,
        regeneratedFromId: original._id,
        variant: variants + 1,
        nameIt: false,
      });
    } finally {
      docs.forEach((d) => wipe(d.dek));
    }
  });

  /** Accepts an edit proposal: a new version of the document, then re-indexing in the background. */
  router.post('/:id/messages/:messageId/proposal/accept', async (req, res) => {
    const auth = authOf(req);
    const conv = await loadConversation(auth.scope, req.params.id);
    const msg = await auth.scope.messages.findOne({
      _id: idOf(req.params.messageId),
      conversationId: conv._id,
    });
    const proposal = msg?.proposal;
    if (!msg || !proposal) throw new HttpError(404, 'not_found');
    if (proposal.status !== 'pending')
      throw new HttpError(409, 'already_decided', { status: proposal.status });
    const doc = await auth.scope.documents.findOne({
      _id: proposal.targetDocumentId,
      deletedAt: null,
    });
    if (!doc) throw new HttpError(404, 'document_not_found');
    if (!doc.currentVersionId?.equals(proposal.baseVersionId)) {
      await markProposal(auth.scope, msg._id, 'stale');
      throw new HttpError(409, 'proposal_stale');
    }
    const keys = await keysFor(ctx, auth.userId);
    const dek = documentKey(keys, doc);
    try {
      const base = await auth.scope.documentVersions.findOne({ _id: proposal.baseVersionId });
      if (!base) throw new HttpError(409, 'proposal_stale');
      const changes: Change[] = openChanges(keys.fields, msg);
      let next: string;
      try {
        next = applyChanges(await readVersionText(ctx.mongo.db, base, dek), changes);
      } catch (err) {
        if (err instanceof EditError) {
          await markProposal(auth.scope, msg._id, 'stale');
          throw new HttpError(409, 'proposal_stale');
        }
        throw err;
      }
      const version = await createVersion(ctx, auth.scope, doc, dek, {
        content: next,
        source: 'proposal',
        fromMessageId: msg._id,
        expectedCurrent: proposal.baseVersionId,
      });
      if (!version) {
        await markProposal(auth.scope, msg._id, 'stale');
        throw new HttpError(409, 'proposal_stale');
      }
      await auth.scope.messages.updateOne(
        { _id: msg._id, 'proposal.status': 'pending' },
        {
          $set: {
            'proposal.status': 'accepted',
            'proposal.resultVersionId': version.id,
            'proposal.decidedAt': new Date(),
          },
        },
      );
      res.json({
        status: 'accepted',
        versionId: version.id.toHexString(),
        versionNo: version.versionNo,
      });
    } finally {
      wipe(dek);
    }
  });

  router.post('/:id/messages/:messageId/proposal/reject', async (req, res) => {
    const auth = authOf(req);
    const conv = await loadConversation(auth.scope, req.params.id);
    const out = await auth.scope.messages.updateOne(
      { _id: idOf(req.params.messageId), conversationId: conv._id, 'proposal.status': 'pending' },
      { $set: { 'proposal.status': 'rejected', 'proposal.decidedAt': new Date() } },
    );
    if (out.matchedCount === 0) throw new HttpError(409, 'already_decided');
    res.json({ status: 'rejected' });
  });

  return router;
}

async function markProposal(scope: UserScope, id: ObjectId, status: EditProposal['status']) {
  await scope.messages.updateOne(
    { _id: id, 'proposal.status': 'pending' },
    { $set: { 'proposal.status': status, 'proposal.decidedAt': new Date() } },
  );
}
