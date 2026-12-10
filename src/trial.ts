/**
 * Tools on trial: tools the agent does not have yet, tried on it before anyone builds them.
 *
 * The question a team has before building a tool is not "can we build it" but "what will the agent do with it": will it reach for
 * it at the right time, with sensible inputs, and stop when the design says stop? A tool on trial answers that with a run. You
 * declare the tool as you mean to build it (its name, what it says it does, the shape of its input) and what calling it does in
 * the simulated world (`run`: plain code for the design's hard rules, a played part for what the world would answer). The
 * harness then does three things the agent's own code never notices:
 *
 *   - it lists the tools in every request in which the agent offers its model tools of its own, with a note of your writing on how
 *     they are meant to be used (a request with no tools, a summary say, is left as it is: it is not asking the model to act)
 *   - when the model calls one, it runs it, hands the result back to the model and lets the model go on, so the reply the agent
 *     finally gets holds only calls to tools the agent really has
 *   - it keeps that exchange in the conversation: the agent's later requests do not hold it (the agent never saw it), so it is
 *     put back where it happened before each one is sent
 *
 * Every call is recorded in its day with what was asked and what came back. Nothing here is the tool itself: a tool that behaves
 * well on trial still has to be built, and the played world's answers are your assumptions about the real one.
 *
 * Requests are read in the Anthropic Messages shape (`system`, `tools`, `messages` with `tool_use` and `tool_result` blocks).
 */
import { createHash } from 'node:crypto';

export interface TrialTool<W = any> {
  /** what the tool says it does, as the model reads it: write it as you would for the real tool */
  description: string;
  /** the shape of its input, as JSON Schema */
  input_schema: Record<string, unknown>;
  /** what calling it does in the simulated world, and what it returns (anything JSON can hold). Throw to refuse the call: the
   *  model is told the reason, as it would be by the real tool */
  run: (input: any, w: W) => unknown | Promise<unknown>;
  /** the call in words, for the day's record ("made a campaign on one platform, paused") */
  say?: (input: any, result: unknown) => string;
}

export interface Trial<W = any> {
  tools: Record<string, TrialTool<W>>;
  /** what the agent is told about the tools on trial, added to its instructions: when to use them and what rules they keep */
  brief?: string;
}

/** one call the agent's model made to a tool on trial */
export interface TrialCall {
  at: string;
  /** the turn it was made in */
  turn: string;
  tool: string;
  /** what it was called with and what came back, each cut short */
  input: string;
  result: string;
  /** set when the tool refused the call: the reason the model was given */
  error?: string;
}

type Block = { type: string; [k: string]: unknown };
type Message = { role: string; content: string | Block[] };
type Request = { system?: unknown; tools?: Array<{ name: string }>; messages: Message[]; [k: string]: unknown };

/** how many times in a row the model may call tools on trial before the turn is stopped: a model that never comes back is a bug */
export const TRIAL_HOPS = 12;

const isRequest = (r: unknown): r is Request => !!r && typeof r === 'object' && Array.isArray((r as Request).messages);
const cutText = (v: unknown, n: number): string => { const s = typeof v === 'string' ? v : JSON.stringify(v) ?? String(v); return s.length > n ? s.slice(0, n) + ' (cut here: ' + (s.length - n) + ' more characters)' : s; };
/** what a message says, without the marks a caller moves from message to message between calls (cache marks) */
const wordsOf = (v: unknown): unknown => Array.isArray(v) ? v.map(wordsOf) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([k]) => k !== 'cache_control').map(([k, x]) => [k, wordsOf(x)])) : v;

/** the calls a reply makes, in order */
export function callsOf(reply: unknown): Array<{ id: string; name: string; input: unknown }> {
  const content = (reply as { content?: unknown })?.content;
  return Array.isArray(content) ? content.filter((b): b is Block => !!b && typeof b === 'object' && (b as Block).type === 'tool_use').map(b => ({ id: String(b.id), name: String(b.name), input: b.input })) : [];
}

/**
 * The tools on trial for one run: what each conversation has been through, so a later request of the same conversation can be
 * sent with those exchanges in place.
 */
export function trialDesk<W>(trial: Trial<W>) {
  /* a conversation: known by its instructions and the words of its first message. What happened on trial inside it, each exchange
     with the number of the agent's own messages that came before it */
  const convs = new Map<string, Array<{ after: number; messages: Message[] }>>();
  const keyOf = (r: Request): string => createHash('sha256').update(JSON.stringify([wordsOf(r.system ?? null), wordsOf(r.messages[0] ?? null)])).digest('hex').slice(0, 16);
  const names = Object.keys(trial.tools);

  return {
    names,
    /** the request as the model gets it: the tools on trial listed, the brief added, and this conversation's earlier exchanges put
     *  back where they happened */
    offer(request: unknown): Request {
      if (!isRequest(request)) throw new Error('Tools on trial need the model\'s requests in the Anthropic Messages shape (a `messages` list): this request has none.');
      /* a request that carries no tools is not asking the model to act (a summary, a rewrite of notes): it goes as it is */
      if (!request.tools?.length) return request;
      const own = request.tools.map(t => t.name), clash = names.find(n => own.includes(n));
      if (clash) throw new Error('The tool on trial "' + clash + '" has the name of a tool the agent already has. Give it another name.');
      const messages: Message[] = [];
      const kept = [...(convs.get(keyOf(request)) ?? [])];
      request.messages.forEach((m, i) => { for (const x of kept.filter(k => k.after === i)) messages.push(...x.messages); messages.push(m); });
      for (const x of kept.filter(k => k.after >= request.messages.length)) messages.push(...x.messages);
      const brief = trial.brief?.trim();
      const system = !brief ? request.system : typeof request.system === 'string' ? request.system + '\n\n' + brief : Array.isArray(request.system) ? [...request.system, { type: 'text', text: brief }] : request.system === undefined ? brief : request.system;
      return { ...request, ...(system !== undefined ? { system } : {}), messages, tools: [...(request.tools ?? []), ...names.map(n => ({ name: n, description: trial.tools[n]!.description, input_schema: trial.tools[n]!.input_schema }))] };
    },
    /**
     * Runs the calls a reply makes to tools on trial and returns the request that follows it, or null when the reply makes none
     * (it then goes back to the agent as it is). A call the reply makes to one of the agent's own tools in the same step is not
     * run: the model is told to make it again, since only the agent can run it and the agent has not seen this step.
     */
    async answer(agentRequest: unknown, sent: Request, reply: unknown, w: W, note: (c: Omit<TrialCall, 'at' | 'turn'>, said: string) => void): Promise<Request | null> {
      const calls = callsOf(reply), mine = calls.filter(c => names.includes(c.name));
      if (!mine.length) return null;
      const others = calls.filter(c => !names.includes(c.name));
      const results: Block[] = [];
      for (const c of mine) {
        const tool = trial.tools[c.name]!;
        let result: unknown, error: string | undefined;
        try { result = await tool.run(c.input, w); } catch (e) { error = e instanceof Error ? e.message : String(e); }
        const text = error !== undefined ? error : typeof result === 'string' ? result : JSON.stringify(result ?? null);
        results.push({ type: 'tool_result', tool_use_id: c.id, content: text, ...(error !== undefined ? { is_error: true } : {}) });
        const said = error !== undefined ? c.name + ' refused: ' + cutText(error, 200) : tool.say ? tool.say(c.input, result) : c.name + ' ' + cutText(c.input, 160);
        note({ tool: c.name, input: cutText(c.input, 600), result: cutText(error ?? result ?? null, 600), ...(error !== undefined ? { error: cutText(error, 600) } : {}) }, said);
      }
      const content = ((reply as { content: Block[] }).content).filter(b => b.type !== 'tool_use' || mine.some(c => c.id === b.id));
      const exchange: Message[] = [
        { role: 'assistant', content },
        { role: 'user', content: [...results, ...(others.length ? [{ type: 'text', text: 'Not run: ' + others.map(c => c.name).join(', ') + '. A step that uses ' + mine.map(c => c.name).join(', ') + ' runs on its own: call ' + (others.length === 1 ? 'it' : 'them') + ' again now if you still want ' + (others.length === 1 ? 'it' : 'them') + '.' }] : [])] },
      ];
      if (isRequest(agentRequest)) {
        const key = keyOf(agentRequest);
        convs.set(key, [...(convs.get(key) ?? []), { after: agentRequest.messages.length, messages: exchange }]);
      }
      return { ...sent, messages: [...sent.messages, ...exchange] };
    },
  };
}
