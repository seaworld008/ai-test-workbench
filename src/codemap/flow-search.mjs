// @ts-check

/** Pure selector shared by the CLI, MCP and the standalone offline viewer.
 * Keep self-contained: the viewer embeds its source without an external runtime.
 * @param {string} raw
 */
export function flowSelector(raw) {
  const term = raw.trim().toLowerCase().replaceAll('\\', '/').replace('::','#');
  const signals = ['job','mqtt','rocketmq','async','sse','websocket','redis','db','rpc','http','cache','transaction'];
  const signal = signals.includes(term) ? term.toUpperCase() : '';
  // Accept package.Class#member, Class.java#member, Class.member() and a full index ID.
  // Dotted paths and API paths must remain literal searches.
  const dotted = !term.includes('/') && !term.includes('#') && /(?:^|\.)[\p{Lu}_$][\p{L}\p{N}_$]*\.[\p{L}_$][\p{L}\p{N}_$]*(?:\(\))?$/u.test(raw.trim())
    && !/\.(?:java|xml|js|ts|vue|php|py)$/i.test(term);
  const split = dotted ? term.lastIndexOf('.') : term.indexOf('#');
  const method = split > 0 && (dotted || term.includes('#'));
  const owner = method ? term.slice(0,split) : '';
  const owners = /\.(java|php)$/.test(owner) ? [owner] : [owner.replaceAll('.', '/')+'.java',owner+'.php'];
  const name = method ? term.slice(split+1).replace(/\(\)$/, '') : '';
  /** @param {string} original @param {Array<{kind:string}>} tags @param {string} [className] */
  function accepts(original,tags,className) {
    if (signal) return tags.some(s=>s.kind===signal);
    if (!method || !name) return false;
    const id = original.toLowerCase().replaceAll('\\','/');
    const hash = id.lastIndexOf('#');
    const file = id.slice(0,hash);
    const symbol = id.slice(hash+1);
    return hash>0 && (owners.some(o=>file===o||file.endsWith('/'+o)) || id===term ||
      (file.endsWith('.php') && className?.toLowerCase().replaceAll('\\','/')===owner))
      && (symbol===name || symbol.replace(/@\d+(?:_\d+)?$/,'')===name);
  }
  return { signal, method, accepts };
}

/** @param {any} x @param {string} lang */
export function localFinding(x,lang) {
  if(lang!=='zh') return x;
  /** @type {Record<string,string[]>} */
  const copy = {
    STALE_PAGE: ['分页请求可能重复读取第一页','循环内计数器在递增，但查询对象的页码只在循环前设置。第一页满时可能重复读取。','核对被调用方是否修改请求、推进游标或移除已处理记录。在页容量前后各测试一次，检查任务能结束且每条记录只处理一次。'],
    QUERY_IN_LOOP: ['循环内逐次查询','循环体中出现了数据访问调用，查询次数可能随条目增长。','比较单条与多条时的实际 SQL 次数，核对批量读取和缓存命中情况。'],
    SERIAL_WAIT: ['逐条等待','循环中存在同步等待，批次耗时可能随数量增长。','计入重试和下游超时，测量最大批次耗时。'],
    UNBOUNDED_LOOP: ['循环退出条件待确认','未找到明确的循环退出路径。','检查取消信号、最大迭代次数和任务重叠。'],
    PUBLISH_LOG_ONLY: ['发布异常可能只记日志','消息发布后的异常处理分支中只看到日志。','断开模拟消息服务，检查失败通知、重试和对账。'],
    ASYNC_WRITE: ['异步写入可能晚于响应','提交的任务可能在调用方返回后写入数据。','模拟工作线程失败，核对持久化、回滚和重复处理。'],
    TENANT_HANDOFF: ['跨线程租户上下文待核查','异步提交前读取了租户上下文，任务中未见明确传递。','用两个租户复用同一工作线程，检查上下文传递及清理。'],
    UNBOUNDED_READ: ['查询行数可能未受限','数据访问调用没有显式传入行数限制。','检查分页插件、最大返回行数和实际基数。'],
    BATCH_FAILURE_POLICY: ['失败批次的补偿待确认','本方法处理了失败项，未发现明确的重试动作。','确认下一轮增量查询能重新选中失败项，尤其是版本未变化的记录。'],
  };
  const text = Object.hasOwn(copy,x.rule) ? copy[x.rule] : undefined;
  return text?{...x,title:text[0],reason:text[1],verify:text[2]}:x;
}
