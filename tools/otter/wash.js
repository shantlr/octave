import * as T from "three";
import { brushVertex, wetEdge } from "./brush.js";

// Paths run through clear paper between marks. The PNG supplies all edge
// transparency, including the broken brushwork between the belly and wake.
const wake = new Path2D(`M364 870 L375 790 L520 732 L550 765
  Q680 853 775 808 L885 764 L975 721 L1085 653 L1127 506 L1170 468 L1325 433
  L1390 640 L1110 774 L675 926 L364 960Z`);
const drops = [
  "M200 500 L276 404 L311 438 L235 525Z",
  "M290 410 L292 285 L489 214 L520 295Z",
  "M464 381 L483 318 L582 304 L569 378Z",
  "M539 279 L553 126 L795 127 L788 229 L579 305Z",
  "M1110 203 L1150 62 L1262 75 L1250 134 L1140 253Z",
  "M1152 265 L1264 139 L1335 150 L1316 230 L1175 273Z",
  "M1100 800 L1150 748 L1210 737 L1218 810 L1118 824Z",
  "M917 891 L964 827 L1090 783 L1098 881 L946 915Z",
  "M750 939 L783 895 L864 876 L884 925 L771 963Z"
].map(path => new Path2D(path));

function sheet(width,height) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas.getContext("2d");
}

export function coatCanvas(image) {
  const body = sheet(image.width,image.height);
  body.drawImage(image,0,0);
  body.globalCompositeOperation = "destination-out";
  for (const path of [wake,...drops]) body.fill(path);
  return body.canvas;
}

export function paint(image,{grain,moisture}) {
  const texture = new T.CanvasTexture(coatCanvas(image));
  const time = { value: 0 };
  const swimming = { value: 0 };
  const uniforms = {pigment:{value:texture}, time, swimming, grain, moisture};
  const fur = new T.ShaderMaterial({
    transparent:true,
    uniforms,
    vertexShader:brushVertex,
    fragmentShader:`
      varying float wetEdge;
      varying vec2 stream;
      varying vec2 paper, inset;
      varying vec3 facing;
      uniform sampler2D pigment, grain;
      uniform float time, moisture;
      vec4 paint(vec2 p){
        return textureLod(pigment,vec2(p.x/1536.,1.-p.y/1024.),.65);
      }
      // Restore the wash beneath the separate eyes, nose and whiskers.
      vec4 coat(vec2 p){
        vec4 ink = paint(p);
        if(p.x>952. && p.x<1158. && p.y>230. && p.y<362.){
          vec2 d = p-vec2(994.,300.);
          vec2 e = p-vec2(1071.,267.);
          vec2 f = p-vec2(1106.,327.);
          mat2 rot = mat2(.8,.6,-.6,.8);
          float eyes = min(length(rot*d/vec2(22.,38.)),length(rot*e/vec2(19.,34.)));
          float nose = length(mat2(.97,.24,-.24,.97)*f/vec2(50.,33.));
          float mask = 1.-smoothstep(1.,1.16,min(eyes,nose));
          vec3 pink = paint(vec2(933.,239.)+mod(p,18.)).rgb;
          ink.rgb = mix(ink.rgb,mix(pink,vec3(1.,.959,.924),smoothstep(933.,1060.,p.x)),mask);
        }
        if(p.x>793. && p.x<1028. && p.y>348. && p.y<514.){
          vec4 above = paint(p-vec2(0.,14.));
          vec4 below = paint(p+vec2(0.,14.));
          float white = max(ink.g,max(paint(p+vec2(0.,3.)).g,paint(p-vec2(0.,3.)).g));
          vec3 fill = above.g<below.g ? above.rgb : below.rgb;
          if(fill.g>.76 && p.x<973.) {
            vec3 flank = paint(vec2(767.,464.)+mod(p,25.)).rgb;
            fill = mix(flank,vec3(.97,.64,.92),smoothstep(814.,970.,p.x));
          }
          if(p.x>=973.) fill = mix(fill,vec3(1.,.84,.91),smoothstep(973.,1001.,p.x));
          fill = mix(fill,ink.rgb,smoothstep(1004.,1028.,p.x));
          ink.rgb = mix(ink.rgb,fill,smoothstep(.78,.89,white));
        }
        return ink;
      }
      void main(){
        vec4 ink = coat(paper);
        vec3 n = normalize(facing);
        float coverage = mix(ink.a,1.,smoothstep(.0,.48,abs(n.z)));
        float rim = 1.-smoothstep(.12,.64,abs(n.z));
        coverage *= 1.-rim*wetEdge*.61;
        if(ink.a < .95) ink = mix(coat(inset),ink,ink.a);
        // Large blooms follow the painted surface through the turn.
        // Turbulence breaks the tide line into smaller scalloped deposits.
        vec2 flow = vec2(cos(time),sin(time));
        vec2 fibre = texture2D(grain,paper/vec2(1760.,1280.)).xy-.5;
        vec2 basin = texture2D(grain,(paper+fibre*9.+flow*4.)/vec2(10240.,6144.)).xy-.5;
        float water = basin.x+.32*fibre.x+.12*basin.y*flow.x;
        float ring = 1.-smoothstep(.0,.095,abs(water-.09));
        float bloom = smoothstep(.06,.27,water);
        float wet = .35*moisture*(1.-smoothstep(.72,.97,ink.g));
        ink.rgb += wet*(bloom*vec3(.143,.095,.044)-ring*vec3(.078,.08,.035));
        // A ribbon of diluted pigment sweeps from the shoulder to the tip.
        // Split its leading edge where the paper catches the brush.
        float u = stream.x;
        float sweep = .33+.18*sin(10.*u-2.*time)+.06*water;
        float across = stream.y-sweep;
        float along = .5+.5*cos(8.*u-2.*time+1.);
        float brush = smoothstep(.34,.62,u)*(1.-smoothstep(.88,1.,u));
        float band = 1.-smoothstep(.01,.17,abs(across));
        float thread = 1.-smoothstep(.0,.026,abs(across-.19));
        float tint = .36*brush*wetEdge*along*(.65*band+.35*thread);
        ink.rgb = mix(ink.rgb,vec3(1.,.76,.88),tint);
        ink.rgb *= 1.+.035*sin(time)*n.y;
        gl_FragColor = sRGBTransferEOTF(vec4(ink.rgb,coverage));
      }`
  });

  function mark(path, x, y, width, height) {
    const layer = sheet(width,height);
    layer.translate(-x,-y);
    layer.clip(path);
    layer.drawImage(image,0,0);
    const map = new T.CanvasTexture(layer.canvas);
    map.colorSpace = T.SRGBColorSpace;
    return {map,x,y,width,height};
  }
  const bounds = [
    [190,400,130,130],[280,205,250,215],[460,300,130,90],
    [530,120,280,195],[1100,60,170,200],[1150,130,190,150],
    [1090,730,140,100],[910,780,200,140],[740,870,150,100]
  ];
  const spray = drops.map((path,i) => mark(path,...bounds[i]));
  return {spray,fur,bleed:wetEdge(uniforms),time,swimming,texture,orbit:mark(wake,350,420,1040,550)};
}
