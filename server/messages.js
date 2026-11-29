const messages = {
  "上传内容过大": "Upload too large.",
  "发布任务已过期。": "This publication has expired.",
  "请求格式错误": "Invalid request format.",
  "请刷新本站页面后重试": "Refresh this page and try again.",
  "发布太频繁，请稍后再试": "Too many uploads. Try again later.",
  "上传内容不完整": "Incomplete upload.",
  "发布信息格式错误": "Invalid map details.",
  "缩略图过大或不完整": "The thumbnail is too large or incomplete.",
  "缩略图格式不支持": "Unsupported thumbnail format.",
  "地图数据无法解压或已损坏": "Map data could not be decompressed or is corrupt.",
  "查看器暂不支持这份存档，请选择其他存档。": "This save format is not supported yet. Choose another save.",
  "请刷新页面并重新打开原始存档后再发布。": "Refresh the page and reopen the original save before publishing.",
  "发布队列已满，请稍后重试": "The publication queue is full. Try again shortly.",
  "请重试发布地图": "Retry publishing the map.",
  "找不到请求的内容": "Content not found.",
  "此操作不可用，请刷新页面后重试": "This action is unavailable. Refresh the page and try again.",
  "地图不存在": "Map not found.",
  "地图不存在或已被作者删除": "Map not found. The author may have deleted it.",
  "只有发布者可以管理这张地图": "Only the publisher can manage this map.",
  "这张地图未在社区展示，无法投票": "Unlisted maps cannot receive votes.",
  "操作太频繁，请稍后再试": "Too many requests. Try again later.",
  "投票值无效": "Invalid vote.",
  "文件不存在": "File not found.",
  "此操作不可用": "Action unavailable.",
  "请求来源无效": "Invalid request origin.",
  "页面不存在": "Page not found.",
  "服务器内部错误": "Internal server error."
};

export function englishError(message) {
  const uploadLimit = /^上传内容过大（上限 (\d+) MB）$/.exec(message);
  if (uploadLimit) return `Upload too large (limit ${uploadLimit[1]} MB).`;
  const inflatedLimit = /^解压后的地图超过 (\d+) MB 发布上限$/.exec(message);
  if (inflatedLimit) return `The decompressed map exceeds the ${inflatedLimit[1]} MiB publishing limit.`;
  return Object.hasOwn(messages, message) ? messages[message] : message;
}
