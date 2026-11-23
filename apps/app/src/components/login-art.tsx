// The sign-in illustration: a letter on its way to the mailbox, under a full moon.

type ArtProps = { className?: string; align?: string };

export function LetterArt({
  className = "absolute inset-0 block size-full",
  align = "xMidYMax slice",
}: ArtProps) {
  return (
    <svg aria-hidden="true" viewBox="0 0 760 900" preserveAspectRatio={align} className={className}>
      <defs>
        <pattern id="si-dot" width="9" height="9" patternUnits="userSpaceOnUse">
          <circle cx="4.5" cy="4.5" r="1.15" fill="#FCEBD2" fillOpacity="0.18" />
        </pattern>
        <pattern id="si-grass" width="12" height="12" patternUnits="userSpaceOnUse">
          <circle cx="3" cy="4" r="1.6" fill="#B6E06A" fillOpacity="0.45" />
          <circle cx="9" cy="10" r="1.2" fill="#2E6B22" fillOpacity="0.5" />
        </pattern>
        <pattern id="si-flowers" width="38" height="26" patternUnits="userSpaceOnUse">
          <circle cx="6" cy="8" r="3.4" fill="#F6C243" />
          <circle cx="24" cy="18" r="2.8" fill="#F28C3F" />
          <circle cx="31" cy="6" r="2" fill="#FCEBD2" />
        </pattern>
        <clipPath id="si-hill">
          <path d="M0 668 C 160 640 330 652 470 700 C 590 742 680 800 760 820 L760 900 L0 900 Z" />
        </clipPath>
        <clipPath id="si-fg">
          <path d="M0 820 C 180 800 380 820 560 868 C 600 878 620 890 628 900 L0 900 Z" />
        </clipPath>
      </defs>
      <rect width="760" height="900" fill="#1C2BB5" />
      <circle cx="600.8" cy="566" r="1.7" fill="#FCEBD2" fillOpacity="0.91" />
      <circle cx="27.7" cy="284.7" r="1.9" fill="#FCEBD2" fillOpacity="0.77" />
      <circle cx="679.9" cy="76.8" r="1.4" fill="#FCEBD2" fillOpacity="0.57" />
      <circle cx="412.7" cy="348.6" r="0.8" fill="#FCEBD2" fillOpacity="0.56" />
      <circle cx="215.1" cy="550.6" r="1.7" fill="#FCEBD2" fillOpacity="0.53" />
      <circle cx="602.3" cy="91.9" r="1.5" fill="#FCEBD2" fillOpacity="0.51" />
      <circle cx="7.3" cy="524.1" r="1.1" fill="#FCEBD2" fillOpacity="0.56" />
      <circle cx="740.9" cy="524.7" r="1.1" fill="#FCEBD2" fillOpacity="0.93" />
      <circle cx="409.3" cy="409.9" r="1" fill="#FCEBD2" fillOpacity="0.92" />
      <circle cx="522.6" cy="580.3" r="1.9" fill="#FCEBD2" fillOpacity="0.60" />
      <circle cx="276.2" cy="107.9" r="1" fill="#FCEBD2" fillOpacity="0.48" />
      <circle cx="231.4" cy="365.8" r="0.8" fill="#FCEBD2" fillOpacity="0.79" />
      <circle cx="258.7" cy="192.9" r="1.8" fill="#FCEBD2" fillOpacity="0.69" />
      <circle cx="242.2" cy="293.9" r="1.6" fill="#FCEBD2" fillOpacity="0.48" />
      <circle cx="735.4" cy="23.5" r="1.7" fill="#FCEBD2" fillOpacity="0.87" />
      <circle cx="19.5" cy="474.8" r="1.2" fill="#FCEBD2" fillOpacity="0.74" />
      <circle cx="12.8" cy="37.6" r="1" fill="#FCEBD2" fillOpacity="0.93" />
      <circle cx="153" cy="455.9" r="1.9" fill="#FCEBD2" fillOpacity="0.92" />
      <circle cx="263.6" cy="219.3" r="1.4" fill="#FCEBD2" fillOpacity="0.84" />
      <circle cx="86.8" cy="451.6" r="1.8" fill="#FCEBD2" fillOpacity="0.88" />
      <circle cx="33.4" cy="568" r="0.9" fill="#FCEBD2" fillOpacity="0.62" />
      <circle cx="462.9" cy="551.7" r="1.2" fill="#FCEBD2" fillOpacity="0.91" />
      <circle cx="413.8" cy="194.3" r="1.2" fill="#FCEBD2" fillOpacity="0.54" />
      <circle cx="64.5" cy="97.8" r="1.6" fill="#FCEBD2" fillOpacity="0.95" />
      <circle cx="126.8" cy="38.6" r="2" fill="#FCEBD2" fillOpacity="0.72" />
      <circle cx="309.6" cy="150" r="1.5" fill="#FCEBD2" fillOpacity="0.86" />
      <circle cx="346.8" cy="258.8" r="0.9" fill="#FCEBD2" fillOpacity="0.91" />
      <circle cx="30.5" cy="301.2" r="1.8" fill="#FCEBD2" fillOpacity="0.52" />
      <circle cx="553.3" cy="570.4" r="1.6" fill="#FCEBD2" fillOpacity="0.84" />
      <circle cx="85.8" cy="266.4" r="1" fill="#FCEBD2" fillOpacity="0.87" />
      <circle cx="226.5" cy="277.4" r="2" fill="#FCEBD2" fillOpacity="0.88" />
      <circle cx="736.1" cy="277.6" r="1.4" fill="#FCEBD2" fillOpacity="0.81" />
      <circle cx="364.3" cy="181.7" r="1.3" fill="#FCEBD2" fillOpacity="0.52" />
      <circle cx="288" cy="593.1" r="2" fill="#FCEBD2" fillOpacity="0.76" />
      <circle cx="379.5" cy="209.7" r="0.9" fill="#FCEBD2" fillOpacity="0.59" />
      <circle cx="276.3" cy="473.8" r="1.7" fill="#FCEBD2" fillOpacity="0.80" />
      <circle cx="277.8" cy="425.6" r="1.1" fill="#FCEBD2" fillOpacity="0.69" />
      <circle cx="225.8" cy="567.9" r="1.6" fill="#FCEBD2" fillOpacity="0.74" />
      <circle cx="14.7" cy="332.7" r="1.1" fill="#FCEBD2" fillOpacity="0.79" />
      <circle cx="352.3" cy="491.8" r="1.6" fill="#FCEBD2" fillOpacity="0.85" />
      <circle cx="266.2" cy="390" r="1.7" fill="#FCEBD2" fillOpacity="0.86" />
      <circle cx="267.8" cy="507.3" r="1.8" fill="#FCEBD2" fillOpacity="0.79" />
      <circle cx="736.1" cy="574.3" r="1.4" fill="#FCEBD2" fillOpacity="0.71" />
      <circle cx="130.3" cy="503.6" r="1.9" fill="#FCEBD2" fillOpacity="0.69" />
      <circle cx="552.3" cy="111.4" r="1.7" fill="#FCEBD2" fillOpacity="0.74" />
      <circle cx="503.8" cy="258.3" r="1.5" fill="#FCEBD2" fillOpacity="0.84" />
      <circle cx="26.7" cy="104.4" r="1.3" fill="#FCEBD2" fillOpacity="0.78" />
      <circle cx="169.8" cy="414.7" r="1.6" fill="#FCEBD2" fillOpacity="0.47" />
      <circle cx="358.7" cy="143.5" r="0.9" fill="#FCEBD2" fillOpacity="0.52" />
      <circle cx="243.4" cy="117.1" r="1" fill="#FCEBD2" fillOpacity="0.47" />
      <circle cx="354.1" cy="234.4" r="1.5" fill="#FCEBD2" fillOpacity="0.75" />
      <circle cx="183.9" cy="542.9" r="0.8" fill="#FCEBD2" fillOpacity="0.65" />
      <circle cx="214.3" cy="251.9" r="0.9" fill="#FCEBD2" fillOpacity="0.87" />
      <circle cx="285.7" cy="31.3" r="1.5" fill="#FCEBD2" fillOpacity="0.50" />
      <circle cx="413.8" cy="210.2" r="1.5" fill="#FCEBD2" fillOpacity="0.93" />
      <circle cx="618.3" cy="257.3" r="1.8" fill="#FCEBD2" fillOpacity="0.77" />
      <circle cx="282.3" cy="93.8" r="1.5" fill="#FCEBD2" fillOpacity="0.73" />
      <circle cx="722" cy="581.1" r="1.5" fill="#FCEBD2" fillOpacity="0.63" />
      <circle cx="674.3" cy="10.6" r="0.9" fill="#FCEBD2" fillOpacity="0.73" />
      <circle cx="466.1" cy="93" r="1.6" fill="#FCEBD2" fillOpacity="0.90" />
      <circle cx="287.1" cy="264.7" r="1.1" fill="#FCEBD2" fillOpacity="0.60" />
      <circle cx="733.4" cy="234.1" r="2" fill="#FCEBD2" fillOpacity="0.91" />
      <circle cx="451.7" cy="163.3" r="2" fill="#FCEBD2" fillOpacity="0.70" />
      <circle cx="316.8" cy="198.3" r="2" fill="#FCEBD2" fillOpacity="0.70" />
      <circle cx="220.2" cy="291.4" r="0.9" fill="#FCEBD2" fillOpacity="0.76" />
      <circle cx="337.7" cy="182.9" r="1.7" fill="#FCEBD2" fillOpacity="0.86" />
      <circle cx="15.9" cy="324.2" r="1.1" fill="#FCEBD2" fillOpacity="0.92" />
      <circle cx="590.9" cy="154.9" r="1.1" fill="#FCEBD2" fillOpacity="0.53" />
      <circle cx="745.6" cy="183" r="1.5" fill="#FCEBD2" fillOpacity="0.69" />
      <circle cx="562.1" cy="79.7" r="1.7" fill="#FCEBD2" fillOpacity="0.60" />
      <circle cx="405.1" cy="208.3" r="1.2" fill="#FCEBD2" fillOpacity="0.71" />
      <circle cx="353.3" cy="223" r="1.7" fill="#FCEBD2" fillOpacity="0.75" />
      <circle cx="33.2" cy="158.9" r="1.3" fill="#FCEBD2" fillOpacity="0.91" />
      <circle cx="670.2" cy="331.9" r="0.8" fill="#FCEBD2" fillOpacity="0.84" />
      <circle cx="325.9" cy="349.6" r="1.6" fill="#FCEBD2" fillOpacity="0.77" />
      <circle cx="366.4" cy="547.9" r="1.3" fill="#FCEBD2" fillOpacity="0.65" />
      <circle cx="643.2" cy="125.9" r="1.2" fill="#FCEBD2" fillOpacity="0.87" />
      <circle cx="55.4" cy="503.4" r="1.6" fill="#FCEBD2" fillOpacity="0.67" />
      <circle cx="220.2" cy="470.6" r="1.9" fill="#FCEBD2" fillOpacity="0.52" />
      <circle cx="363.9" cy="334" r="1.4" fill="#FCEBD2" fillOpacity="0.62" />
      <circle cx="120.8" cy="355.7" r="1.8" fill="#FCEBD2" fillOpacity="0.48" />
      <circle cx="178.1" cy="493.6" r="1.8" fill="#FCEBD2" fillOpacity="0.78" />
      <circle cx="25.1" cy="436.3" r="2" fill="#FCEBD2" fillOpacity="0.95" />
      <circle cx="530.5" cy="38.8" r="1.8" fill="#FCEBD2" fillOpacity="0.56" />
      <circle cx="489" cy="571.8" r="1.7" fill="#FCEBD2" fillOpacity="0.52" />
      <circle cx="224.8" cy="551.6" r="1" fill="#FCEBD2" fillOpacity="0.76" />
      <circle cx="315.6" cy="105.1" r="1.5" fill="#FCEBD2" fillOpacity="0.47" />
      <circle cx="86.9" cy="233.7" r="0.9" fill="#FCEBD2" fillOpacity="0.48" />
      <circle cx="436.3" cy="448" r="1.9" fill="#FCEBD2" fillOpacity="0.52" />
      <circle cx="328.9" cy="195.6" r="1.5" fill="#FCEBD2" fillOpacity="0.69" />
      <circle cx="590" cy="430" r="150" fill="#FCEBD2" fillOpacity="0.04" />
      <circle cx="590" cy="430" r="108" fill="#FCEBD2" fillOpacity="0.07" />
      <circle cx="590" cy="430" r="72" fill="#FCEBD2" />
      <circle cx="566" cy="410" r="14" fill="#F7B07A" fillOpacity="0.4" />
      <circle cx="612" cy="452" r="10" fill="#F7B07A" fillOpacity="0.4" />
      <circle cx="618" cy="402" r="6" fill="#F7B07A" fillOpacity="0.4" />
      <circle cx="572" cy="466" r="5" fill="#F7B07A" fillOpacity="0.4" />
      <path
        d="M0 640 L90 600 L170 618 L260 566 L340 598 L430 556 L520 594 L610 562 L700 588 L760 576 L760 720 L0 720 Z"
        fill="#4B47B8"
      />
      <path
        d="M260 566 L292 584 L280 588 L268 580 L254 590 L246 582 Z M430 556 L460 574 L448 578 L436 570 L422 580 Z"
        fill="#F8EAD6"
      />
      <path d="M0 690 C 200 664 420 676 760 660 L760 740 L0 740 Z" fill="#1D2C86" />
      <path
        d="M0 668 C 160 640 330 652 470 700 C 590 742 680 800 760 820 L760 900 L0 900 Z"
        fill="#66AE3E"
      />
      <path
        d="M0 730 C 170 714 320 738 430 780 C 520 814 560 860 572 900 L0 900 Z"
        fill="#4F9631"
      />
      <path d="M420 900 C 540 832 660 808 760 812 L760 900 Z" fill="#3F8A2C" />
      <rect width="760" height="900" fill="url(#si-grass)" clipPath="url(#si-hill)" />
      <ellipse cx="60" cy="616" rx="14" ry="54" fill="#1E4A28" />
      <ellipse cx="86" cy="630" rx="11" ry="40" fill="#1E4A28" />
      <circle cx="150" cy="650" r="44" fill="#F6C243" fillOpacity="0.12" />
      <rect x="104" y="632" width="86" height="40" fill="#F4E0C2" />
      <path d="M96 634 L147 604 L198 634 Z" fill="#D8462E" />
      <rect x="170" y="604" width="9" height="18" fill="#B8392A" />
      <rect x="116" y="644" width="14" height="12" fill="#F6C243" />
      <rect x="138" y="644" width="14" height="12" fill="#F6C243" />
      <rect x="164" y="648" width="12" height="24" fill="#17183B" />
      <circle cx="178" cy="590" r="6" fill="#FCEBD2" fillOpacity="0.50" />
      <circle cx="186" cy="576" r="8" fill="#FCEBD2" fillOpacity="0.38" />
      <circle cx="198" cy="560" r="10" fill="#FCEBD2" fillOpacity="0.26" />
      <path
        d="M170 672 C 250 690 330 700 360 730 C 392 762 330 790 380 816 C 420 836 470 846 500 852"
        stroke="#E9CB92"
        strokeWidth="12"
        strokeLinecap="round"
        fill="none"
      />
      <path
        d="M170 676 C 250 694 332 704 362 734 C 394 766 332 794 382 820 C 422 840 470 850 500 856"
        stroke="#8A5532"
        strokeWidth="1.5"
        strokeDasharray="3 12"
        fill="none"
      />
      <path d="M560 800 L740 772 M560 814 L740 786" stroke="#8A5532" strokeWidth="3" />
      <rect x="566" y="795" width="5" height="30" fill="#6B3F25" />
      <rect x="616" y="787" width="5" height="30" fill="#6B3F25" />
      <rect x="666" y="780" width="5" height="30" fill="#6B3F25" />
      <rect x="716" y="772" width="5" height="30" fill="#6B3F25" />
      <path
        d="M500 744 C 420 690 440 610 360 568 C 300 538 250 528 214 512"
        stroke="#FCEBD2"
        strokeWidth="3"
        strokeDasharray="2 12"
        strokeLinecap="round"
        fill="none"
        opacity="0.85"
      />
      <path d="M168 492 L226 506 L206 512 Z" fill="#FCEBD2" />
      <path d="M168 492 L206 512 L214 532 Z" fill="#F7B07A" />
      <path d="M206 512 L226 506 L214 532 Z" fill="#D9BF98" />
      <rect x="512" y="776" width="14" height="92" fill="#8A5532" />
      <path
        d="M466 776 L466 734 C 466 708 486 696 512 696 L540 696 C 566 696 584 708 584 734 L584 776 Z"
        fill="#D8462E"
      />
      <path
        d="M466 776 L466 734 C 466 708 486 696 512 696 C 538 696 556 710 556 734 L556 776 Z"
        fill="#B8392A"
      />
      <path
        d="M474 770 L474 736 C 474 716 490 706 510 706 C 530 706 546 716 546 736 L546 770 Z"
        fill="#17183B"
      />
      <g transform="rotate(-14 500 740)">
        <rect x="476" y="722" width="56" height="36" rx="3" fill="#FCEBD2" />
        <path d="M476 724 L504 744 L532 724" stroke="#D9BF98" strokeWidth="2" fill="none" />
        <circle cx="504" cy="744" r="5" fill="#F0663A" />
      </g>
      <rect x="586" y="708" width="5" height="46" fill="#F6C243" />
      <rect x="586" y="708" width="26" height="15" fill="#F6C243" />
      <circle cx="250" cy="640" r="5" fill="#F6C243" fillOpacity="0.18" />
      <circle cx="250" cy="640" r="2" fill="#F6C243" />
      <circle cx="300" cy="700" r="5" fill="#F6C243" fillOpacity="0.18" />
      <circle cx="300" cy="700" r="2" fill="#F6C243" />
      <circle cx="420" cy="660" r="5" fill="#F6C243" fillOpacity="0.18" />
      <circle cx="420" cy="660" r="2" fill="#F6C243" />
      <circle cx="640" cy="720" r="5" fill="#F6C243" fillOpacity="0.18" />
      <circle cx="640" cy="720" r="2" fill="#F6C243" />
      <circle cx="700" cy="690" r="5" fill="#F6C243" fillOpacity="0.18" />
      <circle cx="700" cy="690" r="2" fill="#F6C243" />
      <circle cx="90" cy="700" r="5" fill="#F6C243" fillOpacity="0.18" />
      <circle cx="90" cy="700" r="2" fill="#F6C243" />
      <circle cx="360" cy="640" r="5" fill="#F6C243" fillOpacity="0.18" />
      <circle cx="360" cy="640" r="2" fill="#F6C243" />
      <circle cx="470" cy="610" r="5" fill="#F6C243" fillOpacity="0.18" />
      <circle cx="470" cy="610" r="2" fill="#F6C243" />
      <path
        d="M0 820 C 180 800 380 820 560 868 C 600 878 620 890 628 900 L0 900 Z"
        fill="#2C5A22"
      />
      <rect width="760" height="900" fill="url(#si-flowers)" clipPath="url(#si-fg)" opacity="0.9" />
      <path d="M0 874 C 260 862 520 868 760 870 L760 900 L0 900 Z" fill="#16301A" />
      <rect width="760" height="900" fill="url(#si-dot)" />
    </svg>
  );
}
