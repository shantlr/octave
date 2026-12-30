import * as T from "three";

// A repeatable height field for cold-pressed paper. Sampling the same sheet
// at different scales keeps the fibres stationary when the animal moves.
function paperTexture() {
  const size = 256;
  const data = new Uint8Array(size*size*4);
  let seed = 173;
  for (let i=0; i<data.length; i++) {
    seed = (Math.imul(seed,1664525)+1013904223) >>> 0;
    data[i] = seed >>> 24;
  }
  const texture = new T.DataTexture(data,size,size);
  texture.wrapS = texture.wrapT = T.RepeatWrapping;
  texture.minFilter = texture.magFilter = T.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

// Composite the wet layers first so pigment can bleed between neighbouring
// meshes. Mips provide progressively wider samples of premultiplied colour.
export function watercolor(renderer) {
  const {width,height} = renderer.domElement;
  const target = new T.WebGLRenderTarget(width,height,{
    samples:4, generateMipmaps:true, minFilter:T.LinearMipmapLinearFilter
  });
  const scene = new T.Scene();
  const camera = new T.OrthographicCamera(-1,1,1,-1,0,1);
  const grain = {value:paperTexture()};
  const moisture = {value:0};
  const material = new T.ShaderMaterial({
    depthTest:false, depthWrite:false,
    uniforms:{
      wet:{value:target.texture},
      moisture,grain,absorption:{value:false},
      pixel:{value:new T.Vector2(1/width,1/height)}
    },
    vertexShader:`
      varying vec2 paper;
      void main(){
        paper = uv;
        gl_Position = vec4(position.xy,0.,1.);
      }`,
    fragmentShader:`
      varying vec2 paper;
      uniform sampler2D wet, grain;
      uniform bool absorption;
      uniform float moisture;
      uniform vec2 pixel;
      void main(){
        vec2 p = paper*vec2(840.,600.);
        vec4 tooth = texture2D(grain,p/256.)-.5;
        vec4 fibre = texture2D(grain,p*vec2(.31,.53)/256.)-.5;
        vec4 pool = texture2D(grain,(p+3.*fibre.xy)/vec2(3400.,2400.))-.5;
        float relief = .32*tooth.r+.56*fibre.g+.36*pool.b;

        // Broken edges where a nearly dry brush catches the paper.
        vec2 wick = (.32*tooth.gb+.46*fibre.rb+.78*pool.xy)*pixel;
        vec2 uv = paper+wick*(1.+moisture);
        vec4 paint = textureLod(wet,uv,0.);
        vec4 local = textureLod(wet,uv+wick,1.65);
        vec4 wash = textureLod(wet,uv+wick*2.,3.35);
        if(wash.a+local.a+paint.a<.001) discard;
        float edge = clamp(paint.a-wash.a,0.,1.);
        float dry = smoothstep(.04,.39,relief)*edge;
        float spread = max(0.,.065+.22*pool.g-.14*relief+moisture*.27);
        vec4 stain = mix(local,wash,.38)*spread;
        // A split bristle leaves sparse skips between the body of the
        // stroke and a second thread of ink along its outside edge.
        float split = smoothstep(.04,.32,pool.a+.32*fibre.g);
        vec4 thread = textureLod(wet,paper+wick*8.,.65);
        stain += thread*(1.-local.a)*split*.4;
        vec4 color = paint + stain*(1.-paint.a);
        vec3 pigment = color.rgb/max(color.a,.001);
        vec3 rgb = absorption ? 1.-pigment : sRGBTransferOETF(vec4(pigment,1.)).rgb;

        // Pigment settles in the depressions. A denser tide line forms at
        // the perimeter, with a pale band where water pushes pigment away.
        float light = dot(rgb,vec3(.24,.64,.12));
        float dye = smoothstep(.085,.35,light)*(1.-smoothstep(.88,1.,light));
        float tide = (local.a-wash.a)*.36-edge*.43;
        float deposit = relief*.085 + tide*(.5+.41*moisture) + .019*pool.a;
        // Vary the pigment concentration across marks without tinting
        // the clear paper outside the silhouette.
        deposit += moisture*(.062*pool.r+.05*fibre.a);
        rgb += dye*deposit*vec3(1.,.88,.59);
        rgb = mix(rgb,vec3(1.,.95,.89),dry*.43);
        float alpha = color.a*(1.-dry*.78);
        gl_FragColor = vec4(clamp(rgb,0.,1.)*alpha,alpha);
      }`
  });
  scene.add(new T.Mesh(new T.PlaneGeometry(2,2),material));
  function draw(model,view,motion) {
    material.uniforms.absorption.value = !!motion.absorption;
    const {swim,push,t} = motion;
    moisture.value = .17+.09*(1-Math.cos(t))+swim*(.35+.18*push);
    renderer.setRenderTarget(target);
    renderer.render(model,view);
    renderer.setRenderTarget(null);
    renderer.render(scene,camera);
  }
  return {draw,grain,moisture};
}
