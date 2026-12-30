import * as T from "three";
import { pivot } from "./acting.js";

function oval(parent, material, x,y,z, w,h,d) {
  const shape = new T.SphereGeometry(1,48,32);
  const mesh = new T.Mesh(shape,material);
  mesh.position.set(x-768,512-y,z).sub(pivot);
  mesh.scale.set(w,h,d);
  parent.add(mesh);
  return mesh;
}

// Carry a second, warmer stroke around the ear and down the paws. Both
// swatches stay in object coordinates as the joints turn.
function pigment({texture,time,swimming},x,y,w,h,glaze=0) {
  return new T.ShaderMaterial({
    uniforms:{ sheet:{value:texture}, region:{value:new T.Vector4(x,y,w,h)}, glaze:{value:glaze},time,swimming },
    vertexShader:`
      varying vec3 facing;
      varying vec3 local;
      uniform float time, swimming, glaze;
      void main(){
        facing = normalMatrix*normal;
        local = position;
        float weight = mix(.5-.5*cos(time),1.,swimming);
        float tip = 1.-smoothstep(-.9,.55,position.y);
        float flutter = sin(4.*position.y+3.*time)+.35*sin(9.*position.x-2.*time);
        vec3 p = position+normal*glaze*weight*flutter*.09;
        p.x += weight*glaze*tip*.24*sin(4.*time+2.*position.y);
        gl_Position = projectionMatrix*modelViewMatrix*vec4(p,1.);
      }`,
    fragmentShader:`
      uniform sampler2D sheet;
      uniform vec4 region;
      uniform float glaze;
      varying vec3 local;
      varying vec3 facing;
      void main(){
        vec3 n = normalize(facing);
        vec2 p = region.xy+region.zw*local.xy*vec2(1.,-1.);
        vec3 color = texture2D(sheet,vec2(p.x/1536.,1.-p.y/1024.)).rgb;
        vec2 stroke = vec2(430.,516.) + local.xy*vec2(91.,-62.);
        vec3 rose = texture2D(sheet,vec2(stroke.x/1536.,1.-stroke.y/1024.)).rgb;
        float water = smoothstep(.08,.84,local.x-.38*local.y+.35*(rose.g-.5));
        float border = 1.-smoothstep(.0,.32,abs(n.z));
        color = mix(color,rose,glaze*(.49*water+.25*border));
        gl_FragColor = sRGBTransferEOTF(vec4(color,1.));
      }`
  });
}

function whisker(head, side, index) {
  const root = new T.Group();
  const left = side<0;
  root.position.set(left?60-index*3:205+index*9,left?10-index*22:68-index*24,215);
  head.add(root);
  const length = left?[218,204,134][index]:[100,108,78][index];
  const drop = left?[67,108,105][index]:[-9,28,49][index];
  const path = new T.QuadraticBezierCurve3(new T.Vector3(),
    new T.Vector3(side*length*.53,left?16-index*14:20-index*13,33),
    new T.Vector3(side*length,-drop,side<0?15:-80));
  const shape = new T.TubeGeometry(path,24,1,8);
  const attr = shape.attributes.position;
  const point = new T.Vector3();
  for(let i=0;i<attr.count;i++){
    const u = Math.floor(i/9)/24;
    const center = path.getPointAt(u);
    point.fromBufferAttribute(attr,i).sub(center)
      .multiplyScalar(.35+5.25*Math.sqrt(Math.sin(Math.PI*u))).add(center);
    attr.setXYZ(i,point.x,point.y,point.z);
  }
  root.add(new T.Mesh(shape,new T.MeshBasicMaterial({color:0xfffaff})));
  return root;
}

export function character(scene,paint) {
  const head = new T.Group();
  scene.add(head);
  const ink = new T.MeshBasicMaterial({color:0x240841});
  const eyes = [oval(head,ink,994,300,211,19,35,10),
    oval(head,ink,1071,267,181,16,30,10)];
  const nose = oval(head,pigment(paint,1106,326,33,19),1106,327,236,46,27,34);
  nose.rotation.z = .24;
  const vertices = nose.geometry.attributes.position;
  for(let i=0;i<vertices.count;i++)
    vertices.setX(i,vertices.getX(i)*(1+.33*vertices.getY(i)));
  nose.geometry.computeVertexNormals();
  const earPaint = pigment(paint,706,384,67,55,.36);
  const ear = oval(head,earPaint,723,379,78,94,63,59);
  const farEar = oval(head,earPaint,1028,260,-155,65,48,49);
  farEar.rotation.z = -.4;
  const hairs = [-1,1].flatMap(side=>[0,1,2].map(i=>whisker(head,side,i)));
  const pawPaint = pigment(paint,826,584,61,55,.52);
  const paws = [oval(head,pawPaint,953,563,226,1,1,1),
    oval(head,pawPaint,1093,542,-28,1,1,1)];
  return ({t,seconds,offset,rotation,swim,turn}) => {
    head.quaternion.copy(rotation);
    head.position.copy(pivot).add(offset);
    eyes.forEach((eye,i) => {
      // Uneven blink intervals remain identical on replay and seek.
      const elapsed = Math.min(Math.abs(seconds-3.1-i*.012),Math.abs(seconds-10.95-i*.012));
      const blink = Math.exp(-160*elapsed*elapsed);
      eye.rotation.z = .63;
      eye.scale.y = (i?30:35)*(1-.91*blink);
      eye.position.x = (i?106:29)+3*Math.sin(t*2)+2*Math.sin(t*5);
    });
    ear.position.set(-242+swim*(9-turn*20), -9+swim*6, 78+swim*60);
    farEar.position.y = 110-65*turn*swim;
    ear.rotation.z = .55+.055*Math.sin(2*t-.35*swim);
    hairs.forEach((hair,i) => {
      // Fan the near whiskers forward and keep the far tips clear of the cheek.
      hair.rotation.y = i<3 ? -.84*turn : 0;
      if (i>=3) hair.scale.x = 1-1.6*turn*swim;
      hair.rotation.z = .063*Math.sin(t*3+i*.62)-turn*.15;
    });
    paws.forEach((paw,i) => {
      paw.visible = swim>0;
      const size = i?30:35;
      paw.scale.set(size,size*1.35,size*.8).multiplyScalar(swim);
      paw.rotation.z = -.63+.045*Math.sin(2*t-i*.47);
    });
  };
}
