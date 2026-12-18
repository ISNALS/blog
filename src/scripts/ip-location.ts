/**
 * 共享 IP 定位：网络探针只需要国家码，天气探针需要城市与经纬度。
 * 两个探针共用一次请求，避免同一访客向公共服务重复询价 IP。
 *
 * 源：
 *   - ipwho.is（支持 lang=zh-CN）
 *   - get.geojs.io
 * 都是浏览器直连的公共服务；本站不把结果保存到服务端。天气坐标随后发给
 * Open-Meteo 取当前实况，定位失败时两个探针各自降级，不阻塞页面其余部分。
 */

export interface IpLocation {
  countryCode: string;
  city: string;
  region: string;
  latitude: number;
  longitude: number;
}

type Raw = Record<string, unknown>;
interface Source {
  url: string;
  pick: (j: Raw) => Partial<IpLocation> | null;
}

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

const SOURCES: Source[] = [
  {
    url: 'https://ipwho.is/?lang=zh-CN',
    pick: (j) => {
      if (j.success === false) return null;
      return {
        countryCode: text(j.country_code),
        city: text(j.city),
        region: text(j.region),
        latitude: Number(j.latitude),
        longitude: Number(j.longitude),
      };
    },
  },
  {
    url: 'https://get.geojs.io/v1/ip/geo.json',
    pick: (j) => ({
      countryCode: text(j.country_code),
      city: text(j.city),
      region: text(j.region),
      latitude: Number(j.latitude),
      longitude: Number(j.longitude),
    }),
  },
];

let pending: Promise<IpLocation | null> | null = null;

async function discover(): Promise<IpLocation | null> {
  for (const source of SOURCES) {
    try {
      const res = await fetch(source.url, { signal: AbortSignal.timeout(6500) });
      if (!res.ok) continue;
      const raw = (await res.json()) as Raw;
      const picked = source.pick(raw);
      if (!picked) continue;
      const latitude = Number(picked.latitude);
      const longitude = Number(picked.longitude);
      const countryCode = (picked.countryCode ?? '').toUpperCase();
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) continue;
      if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) continue;
      return {
        countryCode: /^[A-Z]{2}$/.test(countryCode) ? countryCode : '',
        city: picked.city ?? '',
        region: picked.region ?? '',
        latitude,
        longitude,
      };
    } catch {
      /* 换下一个源 */
    }
  }
  return null;
}

/** 返回共享的定位 Promise；失败后下一次调用会重新尝试。 */
export function detectIpLocation(): Promise<IpLocation | null> {
  if (!pending) {
    pending = discover()
      .then((loc) => {
        if (!loc) pending = null;
        return loc;
      })
      .catch(() => {
        pending = null;
        return null;
      });
  }
  return pending;
}
