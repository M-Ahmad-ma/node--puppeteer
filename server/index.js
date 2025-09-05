import puppeteer from "puppeteer-core";
import fs from "fs";

const CHROME_PATH = "/usr/bin/google-chrome";
const visited = new Set();

async function scrapeWallpaperDetails(
  browser,
  detailUrl,
  depth = 0,
  maxDepth = 2,
) {
  if (visited.has(detailUrl) || depth > maxDepth) {
    return null;
  }
  visited.add(detailUrl);

  const page = await browser.newPage();
  page.setDefaultTimeout(60000); // per-page timeout (60s)
  try {
    await page.goto(detailUrl, {
      waitUntil: "domcontentloaded",
      timeout: 30000,
    });

    const meta = await page.$$eval('meta[itemprop="description"]', (tags) =>
      tags.map((tag) => tag.getAttribute("content")),
    );

    let fullImage = "";
    const imgEl = await page.$("#vimg");
    if (imgEl) {
      fullImage = await page.$eval("#vimg", (img) => img.src);
    }

    const relatedRaw = await page.$$eval(".item", (items) =>
      items
        .slice(0, 3)
        .map((item) => {
          const img = item.querySelector("img");
          const link = item.querySelector("a");
          if (!img || !link) return null;

          const src =
            img.src ||
            img.getAttribute("data-src") ||
            img.getAttribute("data-original") ||
            "";

          return {
            detailUrl: link.href,
            thumbnail: src,
            alt: img.alt || "",
          };
        })
        .filter(Boolean),
    );

    const related = [];
    for (const r of relatedRaw) {
      let child = null;
      try {
        child = await scrapeWallpaperDetails(
          browser,
          r.detailUrl,
          depth + 1,
          maxDepth,
        );
      } catch (err) {
        console.error("Failed to scrape related:", r.detailUrl, err.message);
      }
      related.push({
        ...r,
        details: child,
      });
    }

    await page.close();

    return {
      url: detailUrl,
      meta: {
        description: meta[0] || "",
        dimensions: meta[1] || "",
        fileSize: meta[2] || "",
      },
      fullImage,
      related,
    };
  } catch (err) {
    console.error("Failed to scrape:", detailUrl, err.message);
    await page.close();
    return null;
  }
}

async function main() {
  const browser = await puppeteer.launch({
    headless: true,
    executablePath: CHROME_PATH,
    args: ["--no-sandbox", "--disable-setuid-sandbox"],
    protocolTimeout: 120000, // raise global protocol timeout to 120s
  });

  const page = await browser.newPage();
  await page.goto("https://www.wallpaperflare.com/", {
    waitUntil: "domcontentloaded",
  });

  async function scrollPage() {
    await page.evaluate(() => {
      window.scrollBy(0, window.innerHeight);
    });
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }

  const images = [];
  let previousCount = 0;

  while (images.length < 5) {
    await scrollPage();

    const newImages = await page.$$eval(".item", (list) =>
      list
        .map((item) => {
          const img = item.querySelector(".lazy");
          const link = item.querySelector("a");
          if (!img || !link) return null;

          const src = img.src || img.getAttribute("data-src") || "";
          if (!src) return null;

          return {
            detailUrl: link.href,
            thumbnail: src,
            alt: img.alt || "",
            title: img.title || "",
            type: src.split(".").pop(),
          };
        })
        .filter(Boolean),
    );

    for (const img of newImages) {
      if (!images.find((i) => i.detailUrl === img.detailUrl)) {
        images.push(img);
      }
    }

    console.log("Loaded images:", images.length);

    if (images.length === previousCount) {
      console.log("No more new images, stopping scroll.");
      break;
    }
    previousCount = images.length;
  }

  const results = [];

  // concurrency limit: scrape 3 at a time
  const concurrency = 3;
  for (let i = 0; i < images.length; i += concurrency) {
    const batch = images.slice(i, i + concurrency);
    console.log(
      `Scraping detail pages ${i + 1} to ${i + batch.length}/${images.length}`,
    );

    const batchResults = await Promise.all(
      batch.map((img) =>
        scrapeWallpaperDetails(browser, img.detailUrl).then((details) => {
          if (details) {
            return { id: i + 1, ...img, ...details };
          }
          return null;
        }),
      ),
    );

    results.push(...batchResults.filter(Boolean));
  }

  fs.writeFileSync("images.json", JSON.stringify(results, null, 2));
  console.log("Saved", results.length, "images to images.json");

  await browser.close();
}

main();
