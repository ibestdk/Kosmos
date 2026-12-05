import { createServer } from "node:http";
let calls = 0;
createServer(async (request, response) => {
  response.setHeader("Content-Type", "application/json");
  try {
    const texts = [];
    for await (const part of request) texts.push(part);
    const input = JSON.parse(Buffer.concat(texts).toString());
    if (request.url === "/audit" || request.url === "/notify") {
      const audit = request.url === "/audit";
      const rows = audit ? input.records : input.notices;
      const valid = request.headers.authorization === "Bearer forwarding-fixture-only" &&
        input.instance === "kosmos-fixture" && Array.isArray(rows) && rows.length > 0 &&
        rows.every(row => audit ? Number.isInteger(row.id) && typeof row.action === "string" :
          typeof row.key === "string" && typeof row.kind === "string");
      response.statusCode = valid ? 204 : 400;
      response.end();
      return;
    }
    const evidence = JSON.parse(input.messages[1].content);
    calls++;
    if (calls !== 2) {
      response.statusCode = 503;
      response.end(JSON.stringify({ error: "Mock unavailable" }));
      return;
    }
    response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({
      summary: "พบการแจ้งเตือนจากหลักฐานที่บันทึกไว้", impact: "ตรวจสอบผลกระทบที่ระบบต้นทาง",
      observedFacts: ["Kosmos recorded the alert."], hypotheses: ["The underlying cause is uncertain."],
      recommendedChecks: ["Review the source monitoring timeline."], alertIds: [evidence[0].id],
    }) } }], usage: { cost: 0.002, prompt_tokens: 146, completion_tokens: 72 } }));
  } catch {
    response.statusCode = 400;
    response.end(JSON.stringify({ error: "Invalid mock fixture input" }));
  }
}).listen(3000, "0.0.0.0");
