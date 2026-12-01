import { L } from "./i18n";

/** Never render a gateway body or an unknown error containing request details. */
export function modelTestError(raw: unknown): string {
  switch (raw) {
    case "Model service HTTP 401": case "Model service HTTP 403":
      return L("Access denied. Check the API key and its model permissions.", "鉴权失败，请核对密钥及其模型访问权限。");
    case "Model service HTTP 404":
      return L("Endpoint or model not found. Check the base URL and model ID.", "找不到接口或模型，请核对服务地址和模型 ID。");
    case "Model service HTTP 429":
      return L("Rate or quota limit reached. Check the provider’s quota and retry later.", "服务限流或额度已用尽，请检查供应商额度后重试。");
    case "Invalid model response":
      return L("The reply did not match the protocol. Check the protocol and endpoint.", "模型响应不符合协议，请核对所选协议和接口地址。");
    case "Cannot connect to model service":
      return L("This host cannot reach the service. Check its network and the base URL.", "执行主机无法连接服务，请检查网络与服务地址。");
    case "Model service redirect refused":
      return L("The service redirected the request. Enter the final API address.", "服务要求重定向，请填写最终接口地址。");
    case "Model service timed out":
      return L("The provider timed out. Check its availability and retry.", "供应商响应超时，请检查服务状态后重试。");
    case "Test host is offline": case "Test host did not respond in time":
      return L("The host is offline or did not respond. Select an online machine.", "执行主机离线或未及时响应，请选择在线主机。");
    case "Update the selected host to test model services":
      return L("Update Noop on the selected host, then test again.", "请先更新所选主机上的 Noop，再次测试。");
    case "A connection test is already running on this host":
      return L("This host is running another test. Retry when it finishes.", "此主机正在运行其他连接测试，请稍后重试。");
    case "Service changed. Reload and test again.": case "Test expired":
      return L("The service changed or the test expired. Reopen settings and retry.", "服务已变更或测试已过期，请重新打开设置并重试。");
    default: {
      const code = typeof raw === "string" ? /^Model service HTTP ([1-5]\d\d)$/.exec(raw)?.[1] : undefined;
      return code ? L(`The service returned HTTP ${code}. Check its status.`, `模型服务返回 HTTP ${code}，请检查服务状态。`)
        : L("Connection test unavailable. Check the hub and execution host.", "连接测试不可用，请检查 Hub 和执行主机。");
    }
  }
}
