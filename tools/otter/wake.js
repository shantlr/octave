import * as T from "three";

// Paired outside and inside landmarks enclose the original dry brush edges.
// Distance along the stroke follows the curl around
// both ends, so the brush can come back on itself without touching the stem.
export const orbitPath = [
  [1110,508,1136,544], [1195,465,1206,534], [1270,454,1217,552],
  [1354,522,1204,582], [1325,629,1154,622], [1186,726,1065,672],
  [968,818,936,726], [732,898,703,795], [536,943,530,841],
  [408,939,484,834], [352,889,478,819], [365,798,492,806],
  [454,741,511,794], [546,740,550,775]
];

function ribbon({x,y,width,height}) {
  const edge = n => new T.CatmullRomCurve3(orbitPath.map(row =>
    new T.Vector3(row[n],row[n+1],0)),false,"catmullrom",.45);
  const outside = edge(0), inside = edge(2);
  const vertices = [], uv = [], brush = [], indices = [];
  const previous = new T.Vector3();
  let length = 0;
  for (let i=0; i<=156; i++) {
    const a = outside.getPoint(i/156), b = inside.getPoint(i/156);
    const middle = a.clone().lerp(b,.5);
    if (i) length += middle.distanceTo(previous);
    previous.copy(middle);
    for (let j=0; j<=8; j++) {
      const p = a.clone().lerp(b,j/8);
      vertices.push(p.x-768,512-p.y,0);
      uv.push((p.x-x)/width,1-(p.y-y)/height);
      brush.push(length,j/8);
      const k = i*9+j;
      if (i && j) indices.push(k-10,k-1,k,k-10,k,k-9);
    }
  }
  for (let i=0;i<brush.length;i+=2) brush[i] /= length;
  const geometry = new T.BufferGeometry();
  geometry.setIndex(indices);
  geometry.setAttribute("position",new T.Float32BufferAttribute(vertices,3));
  geometry.setAttribute("uv",new T.Float32BufferAttribute(uv,2));
  geometry.setAttribute("brush",new T.Float32BufferAttribute(brush,2));
  return geometry;
}

export function wake({orbit,time,swimming},grain) {
  const paint = new T.ShaderMaterial({
    uniforms:{pigment:{value:orbit.map},time,swimming,grain},
    transparent:true, depthWrite:false, side:T.DoubleSide, forceSinglePass:true,
    vertexShader:`
      uniform float time;
      attribute vec2 brush;
      varying vec2 mark, stroke;
      void main(){
        mark = uv;
        stroke = brush;
        vec3 p = position;
        float flow = 2.*time-6.2831853*brush.x;
        p.y += 8.*sin(flow)+14.*(brush.y-.5)*cos(flow);
        gl_Position = projectionMatrix*modelViewMatrix*vec4(p,1.);
      }`,
    fragmentShader:`
      uniform sampler2D pigment, grain;
      uniform float time, swimming;
      varying vec2 mark, stroke;

      void main(){
        vec4 color = texture2D(pigment,mark);
        vec2 fibre = texture2D(grain,stroke*vec2(.085,.24)).rg-.5;
        fibre += .48*(texture2D(grain,stroke*vec2(.28,.92)).rg-.5);
        // A broad translucent wash stays on the page between passes.
        float phase = 2.*time-6.2831853*stroke.x+.28*fibre.x;
        float pressure = .5+.5*cos(phase);
        float edge = abs(stroke.y-.5)+.1*fibre.y;
        float alpha = swimming*(.46+.54*pressure)*(1.-smoothstep(.26+.14*pressure,.56,edge));
        float thread = 1.-smoothstep(.01,.14,abs(stroke.y-.41+.09*fibre.y));
        color.rgb = mix(color.rgb,vec3(1.,.85,.56),.42*pressure*pressure*thread);
        gl_FragColor = vec4(color.rgb,color.a*alpha);
      }`
  });
  return new T.Mesh(ribbon(orbit),paint);
}
