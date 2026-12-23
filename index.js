import "dotenv/config";
import { Client, Events, GatewayIntentBits } from "discord.js";
import { GoogleGenAI } from "@google/genai";
import fs from "node:fs";
import http from "node:http";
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

const ignoredChannelIds = [
  ...new Set([
    ...(process.env.IGNORED_CHANNEL_IDS || "")
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean),
    "1580161954742276107",
  ]),
];

const REMINDER_MESSAGES = [
  "@everyone সময় নষ্ট করবেন না। Assignment 9 ও 10 এখনো বাকি?\n২৮ ডিসেম্বর SCIC deadline — আজ থেকেই কাজ শুরু করুন। ⏳",
  "@everyone শেষ সপ্তাহ চলছে, আর Assignment 9 ও 10 এখনো শেষ হয়নি?\n২৮ ডিসেম্বর SCIC deadline পর্যন্ত হাতে অল্প সময়। এখনই গতি বাড়ান। 🔥",
  "@everyone ২৮ ডিসেম্বর SCIC deadline মিস করা মানে বড় সুযোগ হাতছাড়া করা।\nAssignment 9 ও 10 শেষ করতে সর্বোচ্চ চেষ্টা করুন — পিছিয়ে থাকার সময় নেই।",
  "@everyone কাজ জমিয়ে রাখবেন না, শেষ মুহূর্তে চাপ পড়বে।\nAssignment 9 ও 10 এখনই করুন — ২৮ ডিসেম্বর SCIC deadline হাতের কাছে।",
  "@everyone OpenCode-এর limit শেষ? শুধু reset-এর জন্য বসে থাকবেন না।\nChatGPT, অন্য AI tool বা Antigravity ব্যবহার করে Assignment 9 ও 10 এগিয়ে নিন — ২৮ ডিসেম্বর SCIC deadline ফেলবেন না। 💡",
  "@everyone পরীক্ষার চাপ থাকলেও দিনে অন্তত ১ ঘণ্টা Assignment 9 ও 10-এর জন্য দিন।\n২৮ ডিসেম্বর SCIC deadline — নিয়মিত ছোট চেষ্টাই আপনাকে শেষ করাবে। 📚",
  "@everyone Assignment 9 ও 10 জমা দেওয়ার সময় Code: MISSION SCIC লিখতে ভুলবেন না।\n২৮ ডিসেম্বর SCIC deadline — সঠিকভাবে submit করুন, শেষ মুহূর্তে ঝামেলা নয়। ✅",
  "@everyone আজ যা করতে পারবেন, কালকে ফেলে রাখবেন না।\nAssignment 9 ও 10 শেষ করে ২৮ ডিসেম্বর SCIC deadline-এর আগেই submit করুন।",
  "@everyone OpenCode limit শেষ হলে থেমে যাবেন না — ChatGPT, অন্য AI tool বা Antigravity দিয়ে কাজ চালিয়ে যান।\nAssignment 9 ও 10 শেষ করতে হবে ২৮ ডিসেম্বর SCIC deadline-এর আগে। ⚙️",
  "@everyone শেষ সপ্তাহে সর্বোচ্চ চেষ্টা দরকার। Assignment 9 ও 10-এ কোনো কাজ বাকি রাখবেন না।\n২৮ ডিসেম্বর SCIC deadline — এখনই শেষ করুন। 💪",
];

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

async function generateReminderMessage() {
  if (!ai) return null;
  const model = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
  try {
    const response = await ai.models.generateContent({
      model,
      contents: `Today's date: ${new Date().toISOString().slice(0, 10)}\n\nKNOWLEDGE:\n${knowledge}\n\nWrite one fresh reminder now.`,
      config: {
        systemInstruction: "You write one fresh, short Bengali Discord reminder for a coding bootcamp. Must start with @everyone. Use a realistic, grounded, urgent but encouraging tone—NO fake job/salary/income hype. Remind about Assignment 9 & 10 and the 28 December SCIC deadline; warn not to waste time or leave work for the last moment; mention that if OpenCode limit is over, they can use ChatGPT, other AI tools, or Antigravity instead of waiting. Use KNOWLEDGE for accurate dates/rules and today's date. Max 3 short lines. Discord-friendly. At most one emoji. No markdown links. Never mention Gemini or being an AI. Do not invent rules/dates beyond KNOWLEDGE.",
        maxOutputTokens: 256,
      },
    });
    return response.text?.trim() || null;
  } catch (err) {
    const status = err?.status ?? err?.code ?? "unknown";
    console.warn(`Gemini reminder generation failed (status: ${status}); using fallback.`);
    return null;
  }
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ],
});

client.once(Events.ClientReady, async (c) => {
  console.log(`Logged in as ${c.user.tag}`);

  const REMINDER_CHANNEL_ID = process.env.REMINDER_CHANNEL_ID?.trim() || "";
  const reminderEnabled =
    (process.env.REMINDER_ENABLED || "true").trim().toLowerCase() !== "false";
  let hours = Number(process.env.REMINDER_INTERVAL_HOURS);
  if (!Number.isFinite(hours) || hours <= 0) hours = 6;

  if (!reminderEnabled || !REMINDER_CHANNEL_ID) {
    console.log("Reminder scheduler disabled.");
    return;
  }

  const intervalMs = hours * 60 * 60 * 1000;

  const channel = await client.channels.fetch(REMINDER_CHANNEL_ID).catch(() => null);
  if (!channel?.isTextBased?.()) {
    console.log("Reminder channel not found or not text-based.");
    return;
  }

  let lastReminderIndex = -1;
  async function sendReminder() {
    if (ignoredChannelIds.includes(REMINDER_CHANNEL_ID)) {
      console.log("Reminder skipped: channel is in IGNORED_CHANNEL_IDS.");
      return;
    }

    let reminderText = await generateReminderMessage();

    if (!reminderText) {
      let index;
      do {
        index = Math.floor(Math.random() * REMINDER_MESSAGES.length);
      } while (REMINDER_MESSAGES.length > 1 && index === lastReminderIndex);
      lastReminderIndex = index;
      reminderText = REMINDER_MESSAGES[index];
    }

    try {
      await channel.send(reminderText);
    } catch (err) {
      console.warn(
        `Reminder send failed (status: ${err?.status ?? err?.code ?? "unknown"}).`,
      );
    }
  }

  const useInterval =
    (process.env.REMINDER_USE_INTERVAL || "true").trim().toLowerCase() !== "false";
  if (useInterval) {
    const timer = setInterval(sendReminder, intervalMs);
    console.log(`Reminder scheduler started (every ${hours}h) for channel ${REMINDER_CHANNEL_ID}.`);
  } else {
    console.log("Reminder interval scheduler disabled (REMINDER_USE_INTERVAL=false); external cron will trigger reminders.");
  }

  if (process.env.CRON_SECRET) {
    const cronSecret = process.env.CRON_SECRET;
    const port = process.env.PORT || process.env.SERVER_PORT || 3000;
    const server = http.createServer(async (req, res) => {
      try {
        const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
        if (req.method === "GET" && url.pathname === "/cron/reminder") {
          if (url.searchParams.get("key") !== cronSecret) {
            res.writeHead(403);
            return res.end("forbidden");
          }
          await sendReminder();
          res.writeHead(200, { "Content-Type": "text/plain" });
          return res.end("ok");
        }
        res.writeHead(404);
        return res.end("not found");
      } catch (err) {
        console.warn(
          `Cron reminder failed (status: ${err?.status ?? err?.code ?? "unknown"}).`,
        );
        if (!res.headersSent) res.writeHead(500);
        return res.end("error");
      }
    });
    server.listen(port, () => {
      console.log(`Cron reminder server listening on port ${port}.`);
    });
  }
});

client.on(Events.MessageCreate, async (message) => {
  if (message.author.bot) return;
  if (ignoredChannelIds.includes(message.channelId)) return;

  const botMentioned = !!client.user && message.mentions.users.has(client.user.id);
  const mentorMentioned =
    message.mentions.users.some(isMentorUser) ||
    /@mursalin\s+hossain/i.test(message.content);

  let replyToBot = false;
  if (!botMentioned && !mentorMentioned && client.user && message.reference?.messageId) {
    try {
      const referenced = await message.channel.messages.fetch(message.reference.messageId);
      replyToBot = referenced.author.id === client.user.id;
    } catch { replyToBot = false; }
  }

  const explicitlyAddressed = botMentioned || mentorMentioned || replyToBot;

  if (!explicitlyAddressed) {
    if (message.mentions.users.some((u) => u.id !== client.user?.id)) return;
    if ((message.mentions.roles?.size ?? 0) > 0) return;
    if (message.reference?.messageId) {
      try {
        const referenced = await message.channel.messages.fetch(message.reference.messageId);
        if (referenced.author.id !== client.user?.id) return;
      } catch { return; }
    }
  }

  const cleaned = message.content
    .replace(/<@!?\d+>/g, ' ')
    .replace(/<@&\d+>/g, ' ')
    .replace(/@mursalin\s+hossain/ig, ' ');
  const query = cleaned.trim().toLowerCase();

  if (query.length < 3) return;
  if (['!', '/', '.', '?', '#'].some((p) => message.content.startsWith(p))) return;

  let answer = answers[query];

  if (!answer) {
    const results = fuse.search(query);
    if (results.length > 0 && results[0].score <= 0.4) answer = results[0].item.answer;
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
    if (!explicitlyAddressed) return;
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
