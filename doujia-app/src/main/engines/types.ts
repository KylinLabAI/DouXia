/**
 * VendorEngine 接口 —— 抽象各 AI 平台的差异
 *
 * 每个平台引擎实现这个接口，提供该平台特有的：
 * - URL/页面识别
 * - 对话采集逻辑（preload 脚本）
 * - 同步删除逻辑（API 调用）
 * - 网络请求拦截配置
 */
export interface VendorEngine {
  /** 平台标识，如 'doubao' | 'yuanbao' | 'chatgpt' */
  readonly name: string
  /** 平台显示名称，如 '豆包' | '元宝' | 'ChatGPT' */
  readonly displayName: string
  /** 平台首页 URL */
  readonly homeUrl: string
  /** BrowserView 的 preload 脚本路径（相对于 preload 输出目录） */
  readonly preloadScript: string

  /**
   * 从 URL 中解析对话 ID
   * @returns 对话 ID 或 null（非对话页面时）
   */
  parseConversationUrl(url: string): string | null

  /**
   * 构造平台端对话详情页 URL
   */
  getChatPageUrl(vendorId: string): string

  /**
   * 构造同步删除请求
   * @param vendorIds 要删除的平台端对话 ID 列表
   * @param queryStr 从网络拦截中获取的查询参数字符串
   * @param cookies 当前 BrowserView 的 cookie 字符串
   */
  buildDeleteRequest(
    vendorIds: string[],
    queryStr: string,
    cookies: string
  ): DeleteRequest

  /**
   * 解析删除响应
   * @returns 各 ID 的删除结果
   */
  parseDeleteResponse(data: unknown): DeleteResult

  /**
   * 获取从页面中提取查询参数的 JS 代码
   * 执行后返回查询参数字符串
   */
  getExtractQueryParamsScript(): string
}

export interface DeleteRequest {
  url: string
  method: string
  headers: Record<string, string>
  body: string
}

export interface DeleteResult {
  success: boolean
  /** 各 vendorId 的删除结果 */
  results: Record<string, boolean>
}

/** 平台注册信息（用于 UI 展示和设置） */
export interface VendorInfo {
  name: string
  displayName: string
  homeUrl: string
  enabled: boolean
}
