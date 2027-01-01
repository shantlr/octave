// The three approved project illustrations. Identity stays stable across renames.
const pictures = [
  new URL("./octies/cosmo.svg", import.meta.url).href,
  new URL("./octies/fox.svg", import.meta.url).href,
  new URL("./octies/frost.svg", import.meta.url).href,
];

export function OctiePicture({id,size=34}:{id:string;size?:number}) {
  const index=Array.from(id).reduce((sum,c)=>sum+c.charCodeAt(0),0)%pictures.length;
  return <img alt="" className="oct-picture" width={size} height={size} src={pictures[index]} />;
}
