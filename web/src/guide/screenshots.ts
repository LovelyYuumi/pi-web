import overviewZh from "./images/overview-zh.jpg";
import overviewEn from "./images/overview-en.jpg";
import skillZh from "./images/skill-zh.jpg";
import skillEn from "./images/skill-en.jpg";
import imageZh from "./images/image-zh.jpg";
import imageEn from "./images/image-en.jpg";

export const GUIDE_SCREENSHOTS = {
  overview: { width: 1648, height: 465, sources: { "zh-CN": overviewZh, en: overviewEn } },
  skill: { width: 762, height: 153, sources: { "zh-CN": skillZh, en: skillEn } },
  image: { width: 585, height: 385, sources: { "zh-CN": imageZh, en: imageEn } }
} as const;

export type GuideScreenshot = keyof typeof GUIDE_SCREENSHOTS;
