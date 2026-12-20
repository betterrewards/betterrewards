import { useTranslations } from "use-intl";
import { useHostingEnv } from "~/components/brand";
import { cn } from "~/lib/utils";

const BETTERREWARDS_NETWORK_URL = "https://betterrewards.network";

// The better rewards identity: a coin cut at 56°, its left half white or blue, its right half orange.
const COIN = {
  standard: [
    "M45.0 -105.7 -96.0 103.4C-120.2 80.1 -135.3 47.4 -135.3 11.2C-135.3 -59.5 -78.0 -116.8 -7.3 -116.8C11.4 -116.8 29.1 -112.8 45.0 -105.7Z",
    "M135.3 -10.4C135.3 60.3 78.0 117.6 7.3 117.6C-20.0 117.6 -45.2 109.1 -66.0 94.6L77.2 -117.6C112.2 -94.8 135.3 -55.3 135.3 -10.4Z",
  ],
  // A wider gap and a fuller coin for 16px.
  small: [
    "M33.5 -99.5 -105.6 106.9C-126.5 84.1 -139.2 53.8 -139.2 20.5C-139.2 -50.2 -81.9 -107.5 -11.2 -107.5C4.6 -107.5 19.6 -104.7 33.5 -99.5Z",
    "M139.2 -12.7C139.2 58.0 81.9 115.3 11.2 115.3C-13.2 115.3 -36.0 108.5 -55.4 96.7L87.7 -115.3C118.9 -92.0 139.2 -54.7 139.2 -12.7Z",
  ],
} as const;

// Lowercase "better rewards" in Instrument Sans SemiBold, cut at the coin's angle.
const WORDMARK =
  "M5972.0 0.0V-84.0Q5955.0 -48.0 5919.0 -24.0Q5869.0 10.0 5800.0 10.0Q5730.0 10.0 5678.5 -22.5Q5627.0 -55.0 5599.0 -114.0Q5571.0 -173.0 5571.0 -253.0Q5571.0 -334.0 5600.0 -394.0Q5629.0 -454.0 5681.5 -487.0Q5734.0 -520.0 5804.0 -520.0Q5876.0 -520.0 5923.0 -486.0Q5953.0 -464.0 5968.0 -431.0V-655.8L6010.7 -720.0H6095.0V0.0ZM358.0 10.0Q285.0 10.0 239.0 -25.0Q205.0 -49.0 190.0 -88.0V0.0H67.0V-655.8L109.7 -720.0H193.0V-425.0Q209.0 -462.0 246.0 -487.0Q294.0 -520.0 366.0 -520.0Q434.0 -520.0 484.5 -487.5Q535.0 -455.0 563.0 -396.0Q591.0 -337.0 591.0 -257.0Q591.0 -176.0 562.0 -116.0Q533.0 -56.0 481.0 -23.0Q429.0 10.0 358.0 10.0ZM1448.0 10.0Q1354.0 10.0 1309.5 -34.5Q1265.0 -79.0 1265.0 -168.0V-411.0H1167.0V-412.0L1232.4 -510.0H1265.0V-626.0L1392.0 -673.0V-510.0H1660.0V-626.0L1787.0 -673.0V-510.0H1926.0V-509.0L1860.6 -411.0H1787.0V-165.0Q1787.0 -128.0 1807.0 -110.0Q1827.0 -92.0 1870.0 -92.0Q1887.0 -92.0 1900.5 -94.5Q1914.0 -97.0 1926.0 -101.0V-3.0Q1914.0 3.0 1892.0 6.5Q1870.0 10.0 1843.0 10.0Q1749.0 10.0 1704.5 -34.5Q1660.0 -79.0 1660.0 -168.0V-411.0H1392.0V-165.0Q1392.0 -128.0 1412.0 -110.0Q1432.0 -92.0 1475.0 -92.0Q1492.0 -92.0 1505.5 -94.5Q1519.0 -97.0 1531.0 -101.0V-3.0Q1519.0 3.0 1497.0 6.5Q1475.0 10.0 1448.0 10.0ZM4053.0 0.0 3897.0 -510.0H4029.0L4117.0 -144.0L4225.0 -510.0H4340.0L4449.0 -146.0L4536.0 -510.0H4665.0L4509.0 0.0H4391.0L4281.0 -363.0L4171.0 0.0ZM906.0 10.0Q825.0 10.0 764.5 -24.0Q704.0 -58.0 670.5 -118.0Q637.0 -178.0 637.0 -256.0Q637.0 -334.0 670.5 -393.5Q704.0 -453.0 764.0 -486.5Q824.0 -520.0 904.0 -520.0Q980.0 -520.0 1036.0 -488.5Q1092.0 -457.0 1123.0 -400.0Q1154.0 -343.0 1154.0 -267.0Q1154.0 -253.0 1153.0 -241.0Q1152.0 -229.0 1150.0 -217.0H765.0Q772.0 -162.0 801.0 -129.0Q838.0 -85.0 907.0 -85.0Q947.0 -85.0 977.0 -100.0Q1007.0 -115.0 1021.0 -146.0H1140.0Q1115.0 -74.0 1055.5 -32.0Q996.0 10.0 906.0 10.0ZM2215.0 10.0Q2134.0 10.0 2073.5 -24.0Q2013.0 -58.0 1979.5 -118.0Q1946.0 -178.0 1946.0 -256.0Q1946.0 -334.0 1979.5 -393.5Q2013.0 -453.0 2073.0 -486.5Q2133.0 -520.0 2213.0 -520.0Q2289.0 -520.0 2345.0 -488.5Q2401.0 -457.0 2432.0 -400.0Q2463.0 -343.0 2463.0 -267.0Q2463.0 -253.0 2462.0 -241.0Q2461.0 -229.0 2459.0 -217.0H2074.0Q2081.0 -162.0 2110.0 -129.0Q2147.0 -85.0 2216.0 -85.0Q2256.0 -85.0 2286.0 -100.0Q2316.0 -115.0 2330.0 -146.0H2449.0Q2424.0 -74.0 2364.5 -32.0Q2305.0 10.0 2215.0 10.0ZM3636.0 10.0Q3555.0 10.0 3494.5 -24.0Q3434.0 -58.0 3400.5 -118.0Q3367.0 -178.0 3367.0 -256.0Q3367.0 -334.0 3400.5 -393.5Q3434.0 -453.0 3494.0 -486.5Q3554.0 -520.0 3634.0 -520.0Q3710.0 -520.0 3766.0 -488.5Q3822.0 -457.0 3853.0 -400.0Q3884.0 -343.0 3884.0 -267.0Q3884.0 -253.0 3883.0 -241.0Q3882.0 -229.0 3880.0 -217.0H3495.0Q3502.0 -162.0 3531.0 -129.0Q3568.0 -85.0 3637.0 -85.0Q3677.0 -85.0 3707.0 -100.0Q3737.0 -115.0 3751.0 -146.0H3870.0Q3845.0 -74.0 3785.5 -32.0Q3726.0 10.0 3636.0 10.0ZM5026.0 0.0Q5021.0 -20.0 5019.0 -44.0Q5017.0 -60.0 5016.0 -80.0Q4996.0 -41.0 4961.0 -19.0Q4915.0 10.0 4849.0 10.0Q4772.0 10.0 4726.5 -28.5Q4681.0 -67.0 4681.0 -132.0Q4681.0 -202.0 4732.0 -243.0Q4783.0 -284.0 4876.0 -298.0L5012.0 -319.0V-344.0Q5012.0 -384.0 4989.5 -404.5Q4967.0 -425.0 4921.0 -425.0Q4876.0 -425.0 4849.5 -408.5Q4823.0 -392.0 4817.0 -361.0H4696.0Q4704.0 -432.0 4764.0 -476.0Q4824.0 -520.0 4925.0 -520.0Q5030.0 -520.0 5084.0 -472.5Q5138.0 -425.0 5138.0 -333.0V-102.0Q5138.0 -78.0 5141.5 -53.0Q5145.0 -28.0 5152.0 0.0ZM6406.0 10.0Q6300.0 10.0 6237.0 -34.5Q6174.0 -79.0 6168.0 -158.0H6283.0Q6288.0 -119.0 6320.0 -99.0Q6352.0 -79.0 6406.0 -79.0Q6455.0 -79.0 6479.5 -94.5Q6504.0 -110.0 6504.0 -139.0Q6504.0 -160.0 6490.0 -173.5Q6476.0 -187.0 6437.0 -196.0L6355.0 -215.0Q6271.0 -233.0 6230.5 -271.5Q6190.0 -310.0 6190.0 -368.0Q6190.0 -439.0 6244.5 -479.5Q6299.0 -520.0 6395.0 -520.0Q6490.0 -520.0 6547.5 -479.5Q6605.0 -439.0 6611.0 -368.0H6496.0Q6491.0 -399.0 6464.5 -415.0Q6438.0 -431.0 6392.0 -431.0Q6349.0 -431.0 6327.0 -417.5Q6305.0 -404.0 6305.0 -378.0Q6305.0 -358.0 6322.0 -344.5Q6339.0 -331.0 6379.0 -321.0L6467.0 -301.0Q6542.0 -284.0 6580.5 -242.0Q6619.0 -200.0 6619.0 -143.0Q6619.0 -70.0 6563.0 -30.0Q6507.0 10.0 6406.0 10.0ZM2539.0 0.0V-510.0H2662.0V-416.0Q2680.0 -460.0 2713.0 -486.0Q2756.0 -520.0 2816.0 -520.0Q2837.0 -520.0 2846.0 -516.0V-397.0Q2841.0 -399.0 2832.0 -399.5Q2823.0 -400.0 2810.0 -400.0Q2737.0 -400.0 2701.0 -368.0Q2665.0 -336.0 2665.0 -266.0V0.0ZM3046.0 0.0V-510.0H3169.0V-416.0Q3187.0 -460.0 3220.0 -486.0Q3263.0 -520.0 3323.0 -520.0Q3344.0 -520.0 3353.0 -516.0V-397.0Q3348.0 -399.0 3339.0 -399.5Q3330.0 -400.0 3317.0 -400.0Q3244.0 -400.0 3208.0 -368.0Q3172.0 -336.0 3172.0 -266.0V0.0ZM5248.0 0.0V-510.0H5371.0V-416.0Q5389.0 -460.0 5422.0 -486.0Q5465.0 -520.0 5525.0 -520.0Q5546.0 -520.0 5555.0 -516.0V-397.0Q5550.0 -399.0 5541.0 -399.5Q5532.0 -400.0 5519.0 -400.0Q5446.0 -400.0 5410.0 -368.0Q5374.0 -336.0 5374.0 -266.0V0.0ZM5837.0 -93.0Q5898.0 -93.0 5934.5 -135.5Q5971.0 -178.0 5971.0 -255.0Q5971.0 -332.0 5934.0 -374.0Q5897.0 -416.0 5836.0 -416.0Q5776.0 -416.0 5739.0 -373.5Q5702.0 -331.0 5702.0 -254.0Q5702.0 -177.0 5739.0 -135.0Q5776.0 -93.0 5837.0 -93.0ZM326.0 -94.0Q387.0 -94.0 423.0 -136.5Q459.0 -179.0 459.0 -256.0Q459.0 -333.0 422.5 -375.0Q386.0 -417.0 325.0 -417.0Q265.0 -417.0 228.0 -374.5Q191.0 -332.0 191.0 -255.0Q191.0 -178.0 228.0 -136.0Q265.0 -94.0 326.0 -94.0ZM767.0 -305.0H1026.0Q1021.0 -359.0 994.0 -389.0Q961.0 -425.0 902.0 -425.0Q838.0 -425.0 801.0 -381.0Q776.0 -352.0 767.0 -305.0ZM2076.0 -305.0H2335.0Q2330.0 -359.0 2303.0 -389.0Q2270.0 -425.0 2211.0 -425.0Q2147.0 -425.0 2110.0 -381.0Q2085.0 -352.0 2076.0 -305.0ZM3497.0 -305.0H3756.0Q3751.0 -359.0 3724.0 -389.0Q3691.0 -425.0 3632.0 -425.0Q3568.0 -425.0 3531.0 -381.0Q3506.0 -352.0 3497.0 -305.0ZM5012.0 -239.0 4897.0 -221.0Q4852.0 -214.0 4829.5 -196.0Q4807.0 -178.0 4807.0 -146.0Q4807.0 -117.0 4828.0 -101.5Q4849.0 -86.0 4886.0 -86.0Q4940.0 -86.0 4976.0 -113.0Q5012.0 -140.0 5012.0 -179.0Z";

/** The split-coin mark without a tile, for dark surfaces (ink, cobalt). */
export function BetterRewardsCoin({
  className,
  small = false,
}: {
  className?: string;
  small?: boolean;
}) {
  const [left, right] = small ? COIN.small : COIN.standard;
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="-150 -150 300 300"
      aria-hidden="true"
      className={className}
    >
      <path fill="#F7EFE3" d={left} />
      <path fill="#F58A4C" d={right} />
    </svg>
  );
}

const INK = "#0B0F1F";
const BLUE = "#1F2AA0";

function IconTile(props: { ground: "light" | "dark"; small: boolean; className?: string }) {
  const [left, right] = props.small ? COIN.small : COIN.standard;
  const onLight = props.ground === "light";
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 400 400"
      aria-hidden="true"
      className={props.className}
    >
      <rect width="400" height="400" rx="92" fill={onLight ? INK : "#FFFFFF"} />
      <g transform={`translate(200 200) scale(${props.small ? 0.86 : 0.78})`}>
        <path fill={onLight ? "#FFFFFF" : BLUE} d={left} />
        <path fill="#F58A4C" d={right} />
      </g>
    </svg>
  );
}

/**
 * The app icon on a tile that stands off its ground, as on betterrewards.network: an ink tile
 * with a white and orange coin on light grounds, a white tile with the blue and orange coin on
 * dark ones. "auto" follows the colour mode; pages pinned to light (`.force-light`) pass "light".
 */
export function BetterRewardsIcon({
  className,
  small = false,
  ground = "auto",
}: {
  className?: string;
  small?: boolean;
  ground?: "auto" | "light" | "dark";
}) {
  if (ground !== "auto") return <IconTile ground={ground} small={small} className={className} />;
  return (
    <>
      <IconTile ground="light" small={small} className={cn(className, "dark:hidden")} />
      <IconTile ground="dark" small={small} className={cn(className, "hidden dark:block")} />
    </>
  );
}

/**
 * Self-hosted instance attribution badge at the bottom of the desktop sidebar.
 * Links back to betterrewards.network.
 */
export function PoweredByBetterRewards() {
  const t = useTranslations("common");
  const { poweredBy } = useHostingEnv();
  if (!poweredBy) return null;
  return (
    <a
      href={BETTERREWARDS_NETWORK_URL}
      target="_blank"
      rel="noopener"
      aria-label="Powered by betterrewards.network"
      className="group flex items-center gap-2.5 rounded-xl border border-sidebar-border bg-card px-3 py-2.5 text-card-foreground shadow-xs transition-[transform,box-shadow] hover:-translate-y-px hover:shadow-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-sidebar focus-visible:outline-none"
    >
      <BetterRewardsIcon small className="size-[30px] flex-none" />
      <span className="flex min-w-0 flex-col gap-1">
        <span className="text-xs leading-none font-medium text-muted-foreground">
          {t("poweredByBadge")}
        </span>
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="67 -720 6552 730"
          aria-hidden="true"
          className="h-[14px] w-auto max-w-full"
        >
          <path fill="currentColor" d={WORDMARK} />
        </svg>
      </span>
    </a>
  );
}

/**
 * Low-profile attribution footer for public-facing pages (directory, join, sign-in).
 * Uses real brand anchor text and `rel="noopener"` (preserving Referer and crawl equity).
 */
export function PoweredByFooter({ className }: { className?: string }) {
  const t = useTranslations("common");
  const { poweredBy } = useHostingEnv();
  if (!poweredBy) return null;
  return (
    <footer
      className={cn(
        "flex items-center justify-center gap-2 text-xs text-muted-foreground",
        className,
      )}
    >
      <BetterRewardsIcon small ground="light" className="size-4 flex-none" />
      <span>
        {t.rich("poweredBy", {
          link: (chunks) => (
            <a
              href={BETTERREWARDS_NETWORK_URL}
              target="_blank"
              rel="noopener"
              className="font-medium text-foreground/85 underline decoration-input underline-offset-4 transition-colors hover:text-primary hover:decoration-primary"
            >
              {chunks}
            </a>
          ),
        })}
      </span>
    </footer>
  );
}
