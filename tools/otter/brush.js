import * as T from "three";

// Two deposits from one stroke. The darker core follows the rig closely.
// The dilute edge lingers where the brush lifted, especially at the tail.
export const brushVertex = `
  uniform float time, swimming;
  attribute vec2 inner, stroke;
  attribute vec3 earlier;
  varying vec2 paper, inset;
  varying vec2 stream;
  varying vec3 facing;
  varying float wetEdge;
  void main(){
    inset = inner;
    paper = vec2(uv.x,1.-uv.y)*vec2(1536.,1024.);
    facing = normalMatrix*normal;
    float u = stroke.x;
    float side = stroke.y;
    float loose = smoothstep(.16,.52,u);
    float taper = 1.-smoothstep(.88,1.,u);
    float rim = 1.-smoothstep(.18,.93,abs(normal.z));
    float pressure = mix(.55*(1.-cos(time)),1.,swimming);
    float phase = 13.*u+1.4*side;
    float swell = sin(phase-2.*time)+.32*sin(2.4*phase-3.*time);
    float bristles = sin(6.*phase+time)+.48*sin(10.*phase-4.*time);
    vec3 travel = earlier-position;
    vec3 drag = travel/(1.+length(travel)/76.);
    float speed = length(drag)/76.;
    float flex = pressure*loose*(1.-smoothstep(.72,.86,u));
    // Let colour wash across the flank after compression. Keep the muzzle
    // registered to the eyes and leave the very tip pinned to the curl.
    float flow = pressure*loose*taper;
    float pulse = sin(9.*u-2.*time+.8*side);
    stream = vec2(u,side);
    vec2 slip = vec2(-15.*pulse,10.*swell)*(1.-side*side);
    paper += flow*slip;
    inset += flow*slip;
    vec3 pos = position;
    // Broad waves shift the volume. Shorter ripples only disturb the rim.
    pos += normal*flex*taper*(swell*(6.-2.*swimming)+rim*bristles*.85);
    pos += drag*flex*(.14+.24*rim);
    wetEdge = flex*(.4+.6*rim);
    #ifdef BLEED
      float spread = 8.+4.*swell+2.*bristles+6.*speed;
      pos += normal*flex*taper*spread;
      pos += drag*flex*taper*(.17+.08*side);
      wetEdge *= (.72+.28*speed)*taper*loose;
    #endif
    gl_Position = projectionMatrix*modelViewMatrix*vec4(pos,1.);
  }
`;

export function wetEdge(uniforms) {
  return new T.ShaderMaterial({
    uniforms, defines:{BLEED:1}, transparent:true, depthWrite:false,
    vertexShader:brushVertex,
    fragmentShader:`
      uniform sampler2D pigment, grain;
      varying vec2 paper, inset;
      varying vec3 facing;
      varying float wetEdge;
      void main(){
        float z = abs(normalize(facing).z);
        float edge = smoothstep(0.,.43,z);
        if(edge*wetEdge<.005) discard;
        vec2 p = mix(inset,paper,.44);
        vec3 dye = textureLod(pigment,vec2(p.x/1536.,1.-p.y/1024.),2.).rgb;
        vec2 pool = texture2D(grain,p/vec2(5200.,3100.)).rg;
        float broken = smoothstep(.18,.73,pool.x+.38*pool.y);
        float alpha = wetEdge*edge*(.57+.43*broken);
        gl_FragColor = sRGBTransferEOTF(vec4(mix(dye,vec3(1.,.61,.91),.36),alpha));
      }`
  });
}
