const { test } = require("node:test");
const assert = require("node:assert/strict");
const vision = require("./vision");
const handlers = require("./handlers");
const respond = require("./respond");
const db = require("./db");
const rateLimit = require("./rateLimit");

test("a blind vision reply falls back to the text answer path and posts nothing itself", async () => {
  const savedVision = vision.analyzeImage;
  const savedRespond = respond.respond;
  const savedMetric = db.recordMetric;
  const savedCheck = rateLimit.check;
  const posted: any[] = [];
  const respondCalls: any[] = [];
  const metrics: any[] = [];
  rateLimit.check = () => ({ allowed: true });
  vision.analyzeImage = async (_u?: any, _q?: any, _c?: any, _t?: any, _d?: any, _r?: any, signal?: any) => {
    if (signal) signal.blind = true;
    return null;
  };
  respond.respond = async (args: any) => {
    respondCalls.push(args);
  };
  db.recordMetric = (...args: any[]) => metrics.push(args);
  try {
    await handlers.handleImage({
      event: {
        ts: "blind-1",
        channel: "C0BLIND",
        channel_type: "channel",
        user: "U-BLIND",
        text: "<@U0C6WPMPQF3> what is this?",
        files: [],
      },
      client: { chat: { postMessage: async (args: any) => posted.push(args) } },
      imageFile: { mimetype: "image/png", url_private: "https://files.slack.com/files-pri/T1-F1/x.png" },
    });
  } finally {
    vision.analyzeImage = savedVision;
    respond.respond = savedRespond;
    db.recordMetric = savedMetric;
    rateLimit.check = savedCheck;
  }
  assert.equal(posted.length, 0, "must never post an empty vision answer");
  assert.equal(respondCalls.length, 1, "falls back to the text answer path");
  assert.match(respondCalls[0].question, /what is this/);
  assert.deepEqual(metrics[0], ["silent", null, "vision_blind_model", null]);
});

export {};

test("with a non-seeing model the image is never sent anywhere", async () => {
  const axios = require("axios");
  const savedFlag = process.env.ORRY_VISION_CAN_SEE;
  const realPost = axios.post;
  const realGet = axios.get;
  let touched = false;
  axios.get = async () => {
    touched = true;
    return { data: Buffer.from("f"), headers: { "content-type": "image/png" } };
  };
  axios.post = async () => {
    touched = true;
    return { data: { choices: [{ message: { content: "invented" } }] } };
  };
  delete process.env.ORRY_VISION_CAN_SEE;
  try {
    const signal: { blind?: boolean } = {};
    assert.equal(
      await vision.analyzeImage("https://example.com/a.png", "what is this?", "", null, "", false, signal),
      null,
    );
    assert.equal(signal.blind, true);
    assert.equal(touched, false, "no fetch and no model call");
  } finally {
    if (savedFlag === undefined) delete process.env.ORRY_VISION_CAN_SEE;
    else process.env.ORRY_VISION_CAN_SEE = savedFlag;
    axios.get = realGet;
    axios.post = realPost;
  }
});
