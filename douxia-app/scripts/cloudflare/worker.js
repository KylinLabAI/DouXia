export default {
  async fetch(request, env) {
    const urlObj = new URL(request.url);

      // 路由1：查询并返回成功HTML页面
      if (urlObj.pathname === "/lookup") {
        const feedbackId = urlObj.searchParams.get("id") || "";
        const appName = urlObj.searchParams.get("app") || "DouXia-App";

        // Build static GitHub search link directly, no API request
        const searchLink = `https://github.com/KylinLabAI/${appName}/issues?q=FeedbackID%3A%20${feedbackId}%20in%3Abody`;

        const html = `
      <!DOCTYPE html>
      <html>
      <body style="font-family:system-ui;padding:30px;text-align:center;">
      <h3>Thanks for your feedback</h3>
      <p>Feedback ID: <strong>${feedbackId}</strong></p>
      <p><a href="${searchLink}" target="_blank">Check status on GitHub</a></p>
      </body>
      </html>
        `;

        return new Response(html, {
          headers: { "Content-Type": "text/html;charset=utf-8" }
        });
    }

    // 路由2：接收Tally表单提交
    if (request.method !== "POST") {
      return new Response("Method Not Allowed", { status: 405 });
    }

    try {
      const rawText = await request.text();
      const payload = JSON.parse(rawText);
      const fields = payload.data.fields;

      // 读取隐藏字段
      const deviceIdField = fields.find(f => f.label === "device_id");
      const appNameField = fields.find(f => f.label === "app_name");
      const osTypeField = fields.find(f => f.label === "os_type");
      const appTypeField = fields.find(f => f.label === "app_type");
      const feedbackIdField = fields.find(f => f.label === "feedback_id");

      const deviceId = deviceIdField?.value || "unknown";
      const appName = appNameField?.value || "DouXia-App";
      const osType = osTypeField?.value || "unknown";
      const appType = appTypeField?.value || "unknown";
      const feedbackId = feedbackIdField?.value || payload.data.submissionId;

      // 下拉选项
      const typeField = fields.find(f => f.label === "What type of feedback would you like to share?");
      let feedbackType = "Uncategorized";
      if (typeField && Array.isArray(typeField.value) && typeField.options) {
        const selectedId = typeField.value[0];
        const selectedOption = typeField.options.find(opt => opt.id === selectedId);
        if (selectedOption) feedbackType = selectedOption.text;
      }

      // 普通字段
      const descField = fields.find(f => f.label === "Please describe your feedback in detail");
      const description = descField?.value || "";
      const emailField = fields.find(f => f.label === "Your email");
      const userEmail = emailField?.value || "Anonymous";

      // 创建Issue
      const repoUrl = `https://api.github.com/repos/KylinLabAI/${appName}/issues`;
      await fetch(repoUrl, {
        method: "POST",
        headers: {
          Authorization: `token ${env.GITHUB_TOKEN.trim()}`,
          "Content-Type": "application/json",
          Accept: "application/vnd.github.v3+json",
          "User-Agent": "Cloudflare-Worker-Tally-Feedback"
        },
        body: JSON.stringify({
          title: `[${feedbackType}] App Feedback`,
          body: `FeedbackID: ${feedbackId}
DeviceID: ${deviceId}
OS Type: ${osType}
App Type: ${appType}
User Email: ${userEmail}
Content:
${description}`,
          labels: ["user-feedback"]
        })
      });

      return new Response("ok", { status: 200 });
    } catch (err) {
      return new Response("error", { status: 500 });
    }
  }
};