// KaTeX for the rich editor, the Richdown diff and exports (bundled to
// media/katex.js and loaded only when a document has math, see
// rich-editor/presentation/math/mathRenderer.js).
//
// The stylesheet comes along with its fonts inlined as data: URLs (woff2
// only, which every engine the editor runs in reads), so one script is all a
// webview, an export or the Orca plugin has to serve.
//
// Built with --loader:.css=text --loader:.woff2=dataurl (see package.json).
import katex from "katex";
import katexCss from "katex/dist/katex.min.css";
import AMSRegular from "katex/dist/fonts/KaTeX_AMS-Regular.woff2";
import CaligraphicBold from "katex/dist/fonts/KaTeX_Caligraphic-Bold.woff2";
import CaligraphicRegular from "katex/dist/fonts/KaTeX_Caligraphic-Regular.woff2";
import FrakturBold from "katex/dist/fonts/KaTeX_Fraktur-Bold.woff2";
import FrakturRegular from "katex/dist/fonts/KaTeX_Fraktur-Regular.woff2";
import MainBold from "katex/dist/fonts/KaTeX_Main-Bold.woff2";
import MainBoldItalic from "katex/dist/fonts/KaTeX_Main-BoldItalic.woff2";
import MainItalic from "katex/dist/fonts/KaTeX_Main-Italic.woff2";
import MainRegular from "katex/dist/fonts/KaTeX_Main-Regular.woff2";
import MathBoldItalic from "katex/dist/fonts/KaTeX_Math-BoldItalic.woff2";
import MathItalic from "katex/dist/fonts/KaTeX_Math-Italic.woff2";
import SansSerifBold from "katex/dist/fonts/KaTeX_SansSerif-Bold.woff2";
import SansSerifItalic from "katex/dist/fonts/KaTeX_SansSerif-Italic.woff2";
import SansSerifRegular from "katex/dist/fonts/KaTeX_SansSerif-Regular.woff2";
import ScriptRegular from "katex/dist/fonts/KaTeX_Script-Regular.woff2";
import Size1Regular from "katex/dist/fonts/KaTeX_Size1-Regular.woff2";
import Size2Regular from "katex/dist/fonts/KaTeX_Size2-Regular.woff2";
import Size3Regular from "katex/dist/fonts/KaTeX_Size3-Regular.woff2";
import Size4Regular from "katex/dist/fonts/KaTeX_Size4-Regular.woff2";
import TypewriterRegular from "katex/dist/fonts/KaTeX_Typewriter-Regular.woff2";

const FONTS = {
  "KaTeX_AMS-Regular.woff2": AMSRegular,
  "KaTeX_Caligraphic-Bold.woff2": CaligraphicBold,
  "KaTeX_Caligraphic-Regular.woff2": CaligraphicRegular,
  "KaTeX_Fraktur-Bold.woff2": FrakturBold,
  "KaTeX_Fraktur-Regular.woff2": FrakturRegular,
  "KaTeX_Main-Bold.woff2": MainBold,
  "KaTeX_Main-BoldItalic.woff2": MainBoldItalic,
  "KaTeX_Main-Italic.woff2": MainItalic,
  "KaTeX_Main-Regular.woff2": MainRegular,
  "KaTeX_Math-BoldItalic.woff2": MathBoldItalic,
  "KaTeX_Math-Italic.woff2": MathItalic,
  "KaTeX_SansSerif-Bold.woff2": SansSerifBold,
  "KaTeX_SansSerif-Italic.woff2": SansSerifItalic,
  "KaTeX_SansSerif-Regular.woff2": SansSerifRegular,
  "KaTeX_Script-Regular.woff2": ScriptRegular,
  "KaTeX_Size1-Regular.woff2": Size1Regular,
  "KaTeX_Size2-Regular.woff2": Size2Regular,
  "KaTeX_Size3-Regular.woff2": Size3Regular,
  "KaTeX_Size4-Regular.woff2": Size4Regular,
  "KaTeX_Typewriter-Regular.woff2": TypewriterRegular,
};

function inlineFonts(css) {
  return css.replace(
    /src:\s*url\(fonts\/([\w-]+\.woff2)\)\s*format\("woff2"\)[^;}]*/g,
    (match, name) => (FONTS[name] ? `src:url(${FONTS[name]}) format("woff2")` : match),
  );
}

if (!document.querySelector("#richdown-katex-styles")) {
  const style = document.createElement("style");
  style.id = "richdown-katex-styles";
  style.textContent = inlineFonts(katexCss);
  document.head.appendChild(style);
}

window.__richdownKatex = katex;
