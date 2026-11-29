/* 票务外链与埋点：把「查得到」接到「买得到」。
   飞猪开放平台只给检索，不下单，所以每张票都要有一条能真正落地的官方渠道：
   - 高铁：12306 单程查询深链，出发站/到达站/日期都带过去，落地即可点车次买
   - 机票：航司官网（按航司名映射），落地后按航班号核对
   - 酒店/景点：飞猪详情与下单页
   所有跳转都走 here()，顺带把城市、商品、目标记一条事件，供推广位算曝光和点击。 */
"use strict";

const BookingLinks = (() => {
  /* 只收确定能打开的航司官网；认不出来就不给这个入口，不猜域名 */
  const AIRLINES = [
    ["中国国际航空", "国航", "https://www.airchina.com.cn/"],
    ["中国东方航空", "东航", "https://www.ceair.com/"],
    ["中国南方航空", "南航", "https://www.csair.com/"],
    ["海南航空", "海航", "https://www.hnair.com/"],
    ["四川航空", "川航", "https://www.sichuanair.com/"],
    ["厦门航空", "厦航", "https://www.xiamenair.com/"],
    ["深圳航空", "深航", "https://www.shenzhenair.com/"],
    ["吉祥航空", "https://www.juneyaoair.com/"],
    ["春秋航空", "https://www.ch.com/"],
    ["山东航空", "https://www.sda.cn/"],
    ["长龙航空", "https://www.loongair.cn/"],
    ["西部航空", "https://www.westair.cn/"],
    ["祥鹏航空", "https://www.luckyair.com/"],
    ["九元航空", "https://www.9air.com/"],
    ["东海航空", "https://www.donghaiair.com/"],
    ["奥凯航空", "https://www.okayair.com/"],
    ["幸福航空", "https://www.joyair.com/"],
    ["瑞丽航空", "https://www.rlair.com/"],
    ["上海航空", "https://www.shanghai-air.com/"],
  ];

  function stationName(value) {
    return String(value == null ? "" : value).replace(/站$/, "").trim();
  }

  function dateOnly(value) {
    const text = String(value == null ? "" : value).trim();
    return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : "";
  }

  /* 12306 单程查询页：带 fs/ts/date 会预填条件，用户在页面上选车次就能下单 */
  function rail({ from, to, date }) {
    const fs = stationName(from);
    const ts = stationName(to);
    const when = dateOnly(date);
    if (!fs || !ts || !when) return "";
    return "https://kyfw.12306.cn/otn/leftTicket/init"
      + "?linktypeid=dc"
      + "&fs=" + encodeURIComponent(fs)
      + "&ts=" + encodeURIComponent(ts)
      + "&date=" + when
      + "&flag=N,N,Y";
  }

  function airline(name) {
    const text = String(name == null ? "" : name);
    if (!text) return null;
    for (const [full, short, url] of AIRLINES) {
      if (text.includes(full) || text.includes(short)) return { label: short, url };
    }
    return null;
  }

  function httpsUrl(value) {
    const text = String(value == null ? "" : value).trim();
    return /^https:\/\//i.test(text) ? text : "";
  }

  /* 记一条事件：失败不影响跳转，所以先开窗再上报，且不等待 */
  function track(kind, detail) {
    try {
      const body = JSON.stringify(Object.assign({ kind }, detail || {}));
      if (navigator.sendBeacon) {
        navigator.sendBeacon("/api/sync/event", new Blob([body], { type: "application/json" }));
        return;
      }
      fetch("/api/sync/event", { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true }).catch(() => {});
    } catch (_) { /* 埋点永远不该挡住用户 */ }
  }

  function here(url, detail) {
    const href = httpsUrl(url);
    if (!href) return false;
    if (detail) track("outbound", Object.assign({ url: href }, detail));
    window.open(href, "_blank", "noopener");
    return true;
  }

  return { rail, airline, here, httpsUrl, track };
})();
window.BookingLinks = BookingLinks;
