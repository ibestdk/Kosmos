import { createServer } from "node:http";
let calls = 0;
const inferenceKey = "sk-or-v1-test-only-kosmos-gui-token";
const paidModel = "fixture/paid";
const freeModel = "fixture/free:free";
const model = (id, name, price, params = ["response_format"]) => ({
  id, name, pricing: { prompt: price, completion: price, request: "0" }, supported_parameters: params,
  architecture: { input_modalities: ["text"], output_modalities: ["text"] },
});
createServer(async (request, response) => {
  response.setHeader("Content-Type", "application/json");
  try {
    if (request.url === "/v1/models" && request.method === "GET") {
      response.end(JSON.stringify({ data: [model(freeModel, "Fixture Free", "0"), model(paidModel, "Fixture Paid", "0.000001"),
        model("fixture/unsupported", "Unsupported", "0", []), model("fixture/variable", "Unknown pricing", "-1")] }));
      return;
    }
    if (request.url === "/v1/key" && request.method === "GET") {
      const management = request.headers.authorization === "Bearer sk-or-v1-fixture-management-key";
      if (!management && request.headers.authorization !== "Bearer " + inferenceKey) response.statusCode = 401;
      response.end(JSON.stringify({ data: { is_management_key: management, is_provisioning_key: false } }));
      return;
    }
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
    const managed = input.model === freeModel || input.model === paidModel;
    if (!managed) calls++;
    if (managed) {
      const routing = input.provider;
      const prices = Object.values(routing?.max_price || {});
      const valid = request.headers.authorization === "Bearer " + inferenceKey &&
        routing?.data_collection === "deny" && routing?.require_parameters === true && routing?.zdr === true && prices.length === 4 &&
        (input.model === freeModel ? prices.every(price => price === 0) : routing.max_price.prompt > 0 && routing.max_price.completion > 0);
      if (!valid) {
        response.statusCode = 400;
        response.end(JSON.stringify({ error: "Missing routing policy" }));
        return;
      }
    }
    if (!managed && calls !== 2) {
      response.statusCode = 503;
      response.end(JSON.stringify({ error: "Mock unavailable" }));
      return;
    }
    response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({
      summary: "พบการแจ้งเตือนจากหลักฐานที่บันทึกไว้", impact: "ตรวจสอบผลกระทบที่ระบบต้นทาง",
      observedFacts: ["Kosmos recorded the alert."], hypotheses: ["The underlying cause is uncertain."],
      recommendedChecks: ["Review the source monitoring timeline."], alertIds: [evidence[0].id],
    }) } }], usage: { cost: input.model === freeModel ? 0 : 0.002, prompt_tokens: 146, completion_tokens: 72 } }));
  } catch {
    response.statusCode = 400;
    response.end(JSON.stringify({ error: "Invalid mock fixture input" }));
  }
}).listen(3000, "0.0.0.0");
