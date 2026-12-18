import "dotenv/config";
import { Client, Events, GatewayIntentBits } from "discord.js";
import { GoogleGenAI } from "@google/genai";
import fs from "node:fs";
import path from "node:path";
import Fuse from "fuse.js";

function stripVowels(str) {
  return str.toLowerCase().replace(/[aeiou]/g, '').replace(/\s+/g, ' ').trim();
}

function isMentorUser(u) {
  return (
    (u.username || '').toLowerCase().replace(/[\s_]/g, '') === 'mursalinhossain' ||
    (u.globalName || '').toLowerCase() === 'mursalin hossain' ||
    (u.displayName || '').toLowerCase() === 'mursalin hossain'
  );
}

// answers.json কে script-এর পাশে খোঁজো, working directory-তে নয়
const answersPath = path.join(import.meta.dirname, "answers.json");
const rawAnswers = JSON.parse(fs.readFileSync(answersPath, "utf-8"));

let knowledge = "";
try {
  knowledge = fs.readFileSync(path.join(import.meta.dirname, "knowledge.md"), "utf-8");
} catch {
  knowledge = "";
}

// key গুলো load-এর সময়ই lowercase+trim করে নাও
const answers = Object.fromEntries(
  Object.entries(rawAnswers).map(([k, v]) => [k.trim().toLowerCase(), v]),
);

const answerEntries = Object.entries(answers).map(([question, answer]) => ({
  question,
  answer,
}));

const fuse = new Fuse(answerEntries, {
  keys: ["question"],
  includeScore: true,
  threshold: 0.4,
  ignoreLocation: true,
});

const strippedAnswers = {};
const strippedEntries = Object.entries(answers).map(([question, answer]) => {
  const strippedQuestion = stripVowels(question);
  strippedAnswers[strippedQuestion] = answer;
  return { question: strippedQuestion, answer };
});

const fuseStripped = new Fuse(strippedEntries, {
  keys: ["question"],
  includeScore: true,
  threshold: 0.45,
  ignoreLocation: true,
});

const ai = process.env.GEMINI_API_KEY
  ? new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY })
  : null;

const qaContext = answerEntries
  .map(({ question, answer }) => `Q: ${question}\nA: ${answer}\n\n`)
  .join("");

const GEMINI_SYSTEM_INSTRUCTION = `You are the "Instructor Bot" for a Discord community.
Use the provided Q&A context and the KNOWLEDGE section below as the primary source.
If the question matches a Q&A entry, answer with that answer.
If the user asks about Life codes, Mission SCIC eligibility, Assignment 9 or 10 submission, deadlines, Milestone 10 schedule, or SCIC rules, answer STRICTLY from KNOWLEDGE / Q&A context. Never invent dates, rules, codes, or Google Meet links.
If KNOWLEDGE does not cover it, say you do not have the info and the mentor will answer — do NOT guess.
Answer in the same language as the user's question (Banglish / Bengali / English).
Keep it short: max ~2 short paragraphs, Discord-friendly.
Do NOT mention Gemini or that you are an AI.
Do NOT output markdown links unless they are in the context.

Q&A context:
${qaContext}

KNOWLEDGE:
${knowledge}`;

async function askGemini(query) {
  if (!ai || !query) return null;
  const model = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
  try {
    const response = await ai.models.generateContent({
      model,
      contents: query,
      config: {
        systemInstruction: GEMINI_SYSTEM_INSTRUCTION,
        maxOutputTokens: 512,
      },
    });
    return response.text?.trim() || null;
  } catch (err) {
    const status = err?.status ?? err?.code ?? "unknown";
    console.warn(`Gemini request failed (status: ${status}); using fallback.`);
    return null;
  }
}

const FOLLOWUP_WINDOW_MS = 3 * 60 * 1000;
const sessions = new Map();

const cleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [key, timestamp] of sessions) {
    if (now - timestamp > FOLLOWUP_WINDOW_MS) {
      sessions.delete(key);
    }
  }
}, 60 * 1000);
cleanupTimer.unref?.();

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ],
});

client.once(Events.ClientReady, (c) => {
  console.log(`Logged in as ${c.user.tag}`);
});

client.on(Events.MessageCreate, async (message) => {
  if (message.author.bot) return;

  const botMentioned = client.user && message.mentions.users.has(client.user.id);
  const mentorMentionedByPing = message.mentions.users.some(isMentorUser);
  const mentorMentionedByText = /@mursalin\s+hossain/i.test(message.content);
  const mentorMentioned = mentorMentionedByPing || mentorMentionedByText;

  let replyToBot = false;
  if (!botMentioned && !mentorMentioned && client.user && message.reference?.messageId) {
    try {
      const referencedMessage = await message.channel.messages.fetch(
        message.reference.messageId,
      );
      replyToBot = referencedMessage.author.id === client.user.id;
    } catch {
      replyToBot = false;
    }
  }

  const sessionKey = `${message.guildId}:${message.channelId}:${message.author.id}`;
  const mentionsOtherUser = message.mentions.users.some(
    (u) => u.id !== client.user?.id && !isMentorUser(u),
  );
  const mentionsAnyRole = (message.mentions.roles?.size ?? 0) > 0;
  const lastActiveAt = sessions.get(sessionKey);
  const followupActive =
    !mentionsOtherUser &&
    !mentionsAnyRole &&
    typeof lastActiveAt === 'number' &&
    Date.now() - lastActiveAt <= FOLLOWUP_WINDOW_MS;

  if (!botMentioned && !mentorMentioned && !replyToBot && !followupActive) return;

  const cleaned = message.content
    .replace(/<@!?\d+>/g, ' ')
    .replace(/<@&\d+>/g, ' ')
    .replace(/@mursalin\s+hossain/ig, ' ');
  const query = cleaned.trim().toLowerCase();
  if (!query) return;

  sessions.set(sessionKey, Date.now());
  let answer = answers[query];

  if (!answer) {
    const results = fuse.search(query);
    if (results.length > 0 && results[0].score <= 0.4) {
      answer = results[0].item.answer;
    }
  }

  if (!answer) {
    const strippedQuery = stripVowels(query);
    if (strippedQuery) {
      answer = strippedAnswers[strippedQuery];
      if (!answer) {
        const strippedResults = fuseStripped.search(strippedQuery);
        if (strippedResults.length > 0 && strippedResults[0].score <= 0.45) {
          answer = strippedResults[0].item.answer;
        }
      }
    }
  }

  if (!answer) {
    answer = await askGemini(query);
  }

  if (answer) {
    await message.reply(answer);
  } else {
    await message.reply(
      `${message.author} আপনার প্রশ্নটি পেয়েছি। এর উত্তরটি এই মুহূর্তে আমার কাছে নেই। অনুগ্রহ করে অপেক্ষা করুন, মেন্টর এসে উত্তরটি দিয়ে দেবেন। ধন্যবাদ।`
    );
  }
});

client.login(process.env.DISCORD_TOKEN);
