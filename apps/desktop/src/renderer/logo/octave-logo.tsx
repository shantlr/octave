import { memo, useLayoutEffect, useRef } from "react";
import { watchActivity } from "./activity.ts";
import "./logo.css";

export const OctaveLogo = memo(function OctaveLogo() {
  const button = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => watchActivity(button.current!), []);
  return (
    <button className="octave-logo" ref={button} aria-label="Wake Octave">
      <svg
        className="logo"
        aria-hidden="true"
        xmlns="http://www.w3.org/2000/svg"
        viewBox="35 -215 1260 1060"
        width="1260"
        height="1060"
        role="img"
        aria-label="Octave"
      >
        <defs>
          <radialGradient
            id="octave-warm"
            gradientUnits="userSpaceOnUse"
            cx="689"
            cy="112"
            r="446"
            gradientTransform="translate(689 112) rotate(-8) scale(.86 1) translate(-689 -112)"
          >
            <stop stopColor="#ffceac" stopOpacity=".96"></stop>
            <stop offset=".23" stopColor="#ffa998" stopOpacity=".94"></stop>
            <stop offset=".45" stopColor="#fa8fae" stopOpacity=".82"></stop>
            <stop offset=".68" stopColor="#dc87d1" stopOpacity=".54"></stop>
            <stop offset=".86" stopColor="#ba85ed" stopOpacity=".2"></stop>
            <stop offset="1" stopColor="#ba85ed" stopOpacity="0"></stop>
          </radialGradient>
          <linearGradient id="octave-iris" gradientUnits="userSpaceOnUse" x1="595" y1="65" x2="746" y2="641">
            <stop stopColor="#d5b5ff"></stop>
            <stop offset=".37" stopColor="#b694fa"></stop>
            <stop offset=".72" stopColor="#9070ed"></stop>
            <stop offset="1" stopColor="#6046d8"></stop>
          </linearGradient>
        </defs>

        <g className="float">
          <g className="pose">
            <g className="bounce">
              <g fill="url(#octave-iris)">
                <path
                  className="manta"
                  id="octave-body"
                  d="M188 336C188 281 243 244 305 251C362 257 409 278 470 240C541 196 559 78 704 78C827 78 861 177 913 229C965 281 1046 271 1056 204C1065 137 1141 147 1141 232C1141 347 1047 393 941 454C832 517 767 659 626 659C468 659 434 541 331 458C268 407 188 405 188 336Z"
                ></path>
              </g>
              <use className="warmth" href="#octave-body" fill="url(#octave-warm)"></use>
              <g className="face" fill="#390c49">
                <ellipse className="surprise" cx="746" cy="320" rx="26" ry="31"></ellipse>
                <g className="awake">
                  <circle cx="681.5" cy="249.5" r="26"></circle>
                  <circle cx="795.5" cy="232.5" r="26"></circle>
                </g>
                <path
                  className="pressed-eyes"
                  transform="translate(738 241) rotate(-8.5)"
                  d="M-83 -6 Q-58 10 -32 2 M32 2 Q58 10 83 -6"
                ></path>
                <path
                  className="sleepy"
                  d="M659 250 q22 24 45 -6 M773 233 q22 24 45 -6"
                  stroke="#390c49"
                  strokeWidth="14"
                  fill="none"
                  strokeLinecap="round"
                ></path>
                <path
                  d="M721 302C735 314 760 313 774 296"
                  fill="none"
                  stroke="#390c49"
                  strokeWidth="14"
                  strokeLinecap="round"
                ></path>
              </g>
            </g>
          </g>
        </g>
        <g className="wisps">
          <defs>
            <radialGradient id="octave-mist">
              <stop stopColor="#b58dbb"></stop>
              <stop offset=".48" stopColor="#c59abc" stopOpacity=".55"></stop>
              <stop offset="1" stopColor="#d8aecb" stopOpacity="0"></stop>
            </radialGradient>
          </defs>
          <g fill="url(#octave-mist)">
            <ellipse cx="648" cy="72" rx="72" ry="78"></ellipse>
            <ellipse cx="746" cy="74" rx="57" ry="69"></ellipse>
          </g>
        </g>
        <g className="effect question" fill="none" stroke="#6745cf" strokeWidth="42" strokeLinecap="round">
          <path d="M903 -27 C900 -146 1100 -133 1041 -26 Q1032 -12 985 15 L985 32 M985 99v1"></path>
        </g>
        <g className="effect alert" stroke="#c76c29" strokeWidth="46" strokeLinecap="round">
          <path d="M700 -117v115 M700 70v1"></path>
        </g>
        <g className="effect moon">
          <path
            transform="translate(369 46) rotate(-12)"
            d="M31 -94 A99 99 0 1 0 96 24 A86 86 0 0 1 31 -94"
            fill="#ffc85b"
          ></path>
        </g>
        <g className="burst" fill="none" strokeLinecap="round" strokeWidth="31" stroke="#9960ee">
          <path d="M491 44l-96 -85 M574 -12l-40 -119 M681 -36v-110 M809 -5l60 -123 M894 48l123 -70"></path>
          <path stroke="#fa7397" strokeWidth="25" d="M476 107l-106 -14 M924 117l98 4 M616 -63l-8 -39 M754 -71l14 -45"></path>
          <g fill="#e975ba" stroke="none">
            <circle cx="318" cy="-69" r="28"></circle>
            <circle cx="966" cy="-111" r="25"></circle>
            <circle cx="457" cy="-149" r="16"></circle>
          </g>
        </g>
        <g className="effect dots" fill="#8061e8">
          <circle cx="590" cy="-12" r="26"></circle>
          <circle cx="680" cy="-12" r="26"></circle>
          <circle cx="770" cy="-12" r="26"></circle>
        </g>
        <g className="effect stars" fill="#f3aa30">
          <g transform="translate(350 25)">
            <path d="M0 -90 Q8 -9 76 0 Q8 9 0 90 Q-8 9 -76 0 Q-8 -9 0 -90Z"></path>
          </g>
          <g transform="translate(1000 25)">
            <path d="M0 -90 Q8 -9 76 0 Q8 9 0 90 Q-8 9 -76 0 Q-8 -9 0 -90Z"></path>
          </g>
        </g>
      </svg>
    </button>
  );
});
