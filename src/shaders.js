// Three passes per frame:
//   1. CELL   one pixel per character: light the photo, animate the eyes, choose a glyph
//   2. GLYPH  one quad per character, placed in 3D by the depth map
//   3. FINISH glow, vignette and grain

const NOISE = `
float hash(float n){ return fract(sin(n*127.1)*43758.5453); }
float rnd(int i,uint salt){ uint h=(uint(i)+salt*7919u)*747796405u+2891336453u; h=((h>>((h>>28)+4u))^h)*277803737u; return float((h>>22)^h)/4294967295.; }
float hash2(vec2 p){ return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453); }
float noise(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f);
  return mix(mix(hash2(i),hash2(i+vec2(1,0)),f.x),mix(hash2(i+vec2(0,1)),hash2(i+vec2(1,1)),f.x),f.y); }
`;

export const SCREEN_VS = `#version 300 es
out vec2 vUv;
void main(){ vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2); vUv=p; gl_Position=vec4(p*2.-1.,0,1); }`;

export const CELL_FS = `#version 300 es
precision highp float; precision highp int;
uniform sampler2D uPhoto,uMaps,uShapes,uWords;
uniform vec2 uGrid; uniform float uAspect,uTime,uBlush,uDark,uPage,uCheekSize,uLampPower,uEyeCount,uGlyphs,uWordLen,uWave,uMotion;
uniform vec4 uEyeA[2];   // centre xy, half width, half height (y and h in width units)
uniform vec4 uEyeB[2];   // cos, sin of tilt, iris xy
uniform vec2 uGaze,uLids; uniform vec4 uCheeks; uniform vec3 uLamp; uniform int uLook;
layout(location=0) out vec4 oInk;    // colour, glyph index
layout(location=1) out vec4 oShape;  // alpha, depth, hair, coverage
${NOISE}
float value(vec3 c){ return mix(dot(c,vec3(.299,.587,.114)),max(c.r,max(c.g,c.b)),.45); }

// The photo, with eyelids and irises moved.
vec3 live(vec2 uv,float lod){
  float closed=0.; vec3 lidCol=vec3(0);
  for(int i=0;i<2;i++){
    if(float(i)>=uEyeCount) break;
    vec4 a=uEyeA[i],b=uEyeB[i];
    vec2 d=vec2(uv.x-a.x,uv.y/uAspect-a.y);
    vec2 p=vec2(d.x*b.x+d.y*b.y,-d.x*b.y+d.y*b.x)/vec2(a.z,a.w);
    float r=dot(p*vec2(.70,.50),p*vec2(.70,.50));
    if(r>1.) continue;
    float shut=i==0?uLids.x:uLids.y, lid=mix(-2.,1.05,shut)-.45*p.x*p.x*shut;
    vec2 q=p;
    if(shut>.02){
      // eyelid: soft skin borrowed from above and below the eye, with a lash line at its edge
      vec2 up=vec2(p.x*.9,-2.7)*vec2(a.z,a.w), dn=vec2(p.x*.9,2.9)*vec2(a.z,a.w);
      vec3 s1=textureLod(uPhoto,a.xy*vec2(1.,uAspect)+vec2(up.x*b.x-up.y*b.y,(up.x*b.y+up.y*b.x)*uAspect),3.2).rgb;
      vec3 s2=textureLod(uPhoto,a.xy*vec2(1.,uAspect)+vec2(dn.x*b.x-dn.y*b.y,(dn.x*b.y+dn.y*b.x)*uAspect),3.2).rgb;
      lidCol=mix(s1,s2,smoothstep(-1.6,1.6,p.y));
      lidCol*=1.-.72*smoothstep(.55,.1,abs(p.y-lid))*smoothstep(1.25,.8,abs(p.x));
      closed=(1.-smoothstep(.62,1.,r))*(shut>.9?1.:smoothstep(.3,-.1,p.y-lid));
    }
    q-=uGaze*vec2(.26,.22)*(1.-r)*(1.-r)*1.5;
    vec2 m=(q-p)*vec2(a.z,a.w);
    uv+=vec2(m.x*b.x-m.y*b.y,(m.x*b.y+m.y*b.x)*uAspect);
  }
  return mix(textureLod(uPhoto,uv,lod).rgb,lidCol,closed);
}
void main(){
  vec2 cell=floor(gl_FragCoord.xy), uv=(cell+.5)/uGrid, st=1./uGrid;
  vec4 maps=texture(uMaps,uv);
  float feather=smoothstep(1.,.70,uv.y)*smoothstep(0.,.03,uv.x)*smoothstep(1.,.97,uv.x);
  if(uPage>.5){                                       // a page of the book: torn paper edges
    vec2 q=min(uv,1.-uv)*vec2(uAspect,1.);
    feather=smoothstep(.0,.008,min(q.x,q.y)-noise(uv*vec2(42.*uAspect,42.))*.012-noise(uv*8.)*.012);
  }
  float alpha=smoothstep(.55,.9,maps.r)*feather;
  if(alpha<.02){ oInk=vec4(0); oShape=vec4(0,maps.g,0,0); return; }

  // surface direction from the depth map, then a lamp hanging in front of it
  vec2 e=vec2(.011,.011*uAspect);
  float l=2.5;
  float dx=textureLod(uMaps,uv+vec2(e.x,0),l).g-textureLod(uMaps,uv-vec2(e.x,0),l).g;
  float dy=textureLod(uMaps,uv+vec2(0,e.y),l).g-textureLod(uMaps,uv-vec2(0,e.y),l).g;
  vec3 n=normalize(vec3(-dx*14.,-dy*14.,1.));
  vec3 pos=vec3(uv.x,uv.y/uAspect,maps.g*.28);
  vec3 L=vec3(uLamp.x,uLamp.y/uAspect,uLamp.z)-pos;
  float dist=length(L); L/=dist;
  // in the dark the lamp is smaller, and softer so it never cuts hard shadows into the face
  float lit=max(mix(dot(n,L),dot(n,L)*.45+.55,uDark),0.)*uLampPower/(1.+9.*dist*dist+uDark*520.*pow(dist*dist,3.));
  float spec=pow(max(dot(n,normalize(L+vec3(0,0,1))),0.),24.)*uLampPower/(1.+14.*dist*dist);
  float ambient = uLook==1 ? .10 : uLook==2 ? .92 : .60;
  float gain    = uLook==1 ? 2.3 : uLook==2 ? .25 : .62;
  vec3 lampCol  = uLook==1 ? vec3(1.,.74,.42) : vec3(1.,.95,.88);
  if(uPage>.5){ ambient=.92; gain=.4; spec*=.3; }
  if(uLook==4) lampCol=vec3(1.,.82,.86);
  ambient*=1.-.94*uDark; gain*=1.+.5*uDark;          // lights out: only the lamp is left
  vec3 light=vec3(ambient)+lampCol*lit*gain;

  // six samples per cell describe its shape
  float lod=max(0.,log2(1600./uGrid.x/2.6));
  float s[6]; float top=0.; vec3 col=vec3(0); float around=value(textureLod(uPhoto,uv,6.).rgb), near=value(textureLod(uPhoto,uv,4.2).rgb);
  float sheen=maps.b*(noise(vec2(uv.x*26.+uv.y*7.,uv.y*9.-uTime*.55))-.35)*.22*uMotion;
  for(int k=0;k<6;k++){
    vec2 o=(vec2(float(k%2),float(k/2))-vec2(.5,1.))*vec2(.5,.333);
    vec3 c=live(uv+o*st,lod); col+=c/6.;
    float v=value(c); v+=(v-around)*.55+(v-near)*.75;           // local contrast keeps eyes and smile crisp
    v=max(v,0.); v=pow(v,1.12)*1.12*value(light); v=v/(1.+.22*v*v);
    if(uLook==2) v=1.-smoothstep(.06,.74,v);
    if(uLook==3) v=(.22+1.15*v)*(.25+.75*maps.g*lit*1.2+.3*smoothstep(.35,.0,abs(fract(maps.g*16.-uTime*.15)-.5)));
    s[k]=clamp(v+maps.b*.05+sheen+spec*.25,0.,1.); top=max(top,s[k]);
  }
  float cover=0.;
  for(int k=0;k<6;k++){ s[k]=pow(s[k]/max(top,.001),uLook==2?1.:1.5)*top; cover+=s[k]/6.; }

  float glyph=0.;
  if(uWordLen>.5){
    glyph=texelFetch(uWords,ivec2(int(mod(cell.y*uGrid.x+cell.x,uWordLen)),0),0).r;
  } else {
    float best=1e9;
    for(int g=0;g<int(uGlyphs);g++){
      vec4 A=texelFetch(uShapes,ivec2(g,0),0),B=texelFetch(uShapes,ivec2(g,1),0);
      vec3 u=vec3(s[0],s[1],s[2])-A.xyz, w=vec3(s[3],s[4],s[5])-vec3(A.w,B.xy);
      float d=dot(u,u)+dot(w,w); if(d<best){ best=d; glyph=float(g); }
    }
  }
  // a front of scrambled characters sweeps across when the words change
  float front=abs(distance(vec2(uv.x,uv.y/uAspect),vec2(.45,.3))-uWave);
  if(uWave<1.6 && front<.05) glyph=floor(hash2(cell+floor(uTime*24.))*uGlyphs);

  vec3 ink;
  float v=value(col);
  if(uLook==2){
    ink=mix(col*.55,vec3(.10,.09,.16),.45);
    if(uWordLen>.5) ink=mix(vec3(.93,.90,.84),ink,clamp(cover*1.5,0.,1.));
  } else if(uLook==3){
    ink=mix(vec3(.12,.20,.75),mix(vec3(.95,.25,.42),vec3(1.,.86,.45),smoothstep(.55,1.,maps.g)),smoothstep(.12,.62,maps.g));
    ink*=.45+.75*cover;
  } else {
    vec3 hue=col/max(max(col.r,max(col.g,col.b)),.06);
    float b=uWordLen>.5 ? cover*1.35+.02 : .16+cover*1.05;
    ink=hue*b*mix(vec3(1),lampCol,clamp(lit*gain*.5,0.,1.))+spec*.22*lampCol;
    ink=mix(vec3(value(ink)),ink,1.12);
    ink+=maps.b*vec3(.05,.035,.03);
    if(uLook==4) ink=mix(ink,value(ink)*vec3(1.22,.70,.84),.5);
    ink*=mix(1.,clamp(value(light)*1.5,.10,1.),uDark);
  }
  vec2 here=vec2(uv.x,uv.y/uAspect), c1=(here-uCheeks.xy)/uCheekSize, c2=(here-uCheeks.zw)/uCheekSize;
  float rosy=uBlush*(exp(-dot(c1,c1))+exp(-dot(c2,c2)));
  ink=mix(ink,ink*vec3(1.2,.66,.74)+vec3(.14,.0,.04),rosy*.85);
  ink/=max(1.,max(ink.r,max(ink.g,ink.b)));   // too bright: keep the hue, don't clip to yellow
  oInk=vec4(max(ink,0.),glyph/255.);
  oShape=vec4(alpha,maps.g,maps.b,cover);
}`;

export const GLYPH_VS = `#version 300 es
precision highp float; precision highp int;
uniform sampler2D uInk,uShape,uSparks; uniform mat4 uView;
uniform vec2 uGrid,uAtlas; uniform float uAspect,uTime,uIntro,uGlyphs,uMotion,uRelief,uDust,uHeart,uPage,uTurn,uReal; uniform int uLook;
uniform vec3 uRipple[4]; uniform vec2 uFace,uCentre,uLampAt; uniform int uWeather;
out vec2 vUv,vPhoto; out vec4 vInk; out float vFill; out vec2 vReal;
${NOISE}
void main(){
  vec2 corner=vec2(gl_VertexID&1,gl_VertexID>>1);
  int cols=int(uGrid.x), total=cols*int(uGrid.y), id=gl_InstanceID;
  vec2 size=vec2(uAspect,1.)/uGrid; vec3 p; vec4 ink; float alpha,glyph,scale=1.,spin=0.,squash=1.;
  float r1=rnd(id,1u),r2=rnd(id,2u),r3=rnd(id,3u);
  vFill=0.; vReal=vec2(0,1); vPhoto=vec2(0);
  if(id<total){
    ivec2 c=ivec2(id%cols,id/cols);
    vec4 shape=texelFetch(uShape,c,0);
    if(shape.r<.02){ gl_Position=vec4(2,2,2,1); return; }
    ink=texelFetch(uInk,c,0); alpha=shape.r; glyph=floor(ink.a*255.+.5);
    vec2 uv=(vec2(c)+.5)/uGrid;
    p=vec3((uv.x-.5)*uAspect,.5-uv.y,(shape.g-.5)*uRelief);
    // breathing lifts the chest, barely moves the head
    float chest=smoothstep(uFace.y+.12,uFace.y+.45,uv.y)*(1.-uPage), breath=sin(uTime*1.25);
    p.y+=breath*.0045*chest*uMotion; p.z+=breath*.012*chest*uMotion;
    p.xy+=vec2(sin(uTime*.5),cos(uTime*.4))*.0022*(1.-chest)*uMotion;
    // wind: long slow gusts with finer strands riding on them
    float gust=.45+.55*sin(uTime*.35+sin(uTime*.21)*2.);
    float w1=noise(vec2(uv.x*7.-uTime*.7,uv.y*5.+uTime*.2))-.5, w2=noise(vec2(uv.x*34.-uTime*1.9,uv.y*11.))-.5;
    float loose=shape.b*(.35+.65*smoothstep(uFace.y-.25,uFace.y+.25,uv.y));
    p+=loose*uMotion*gust*vec3(.020*w1+.009*w2+.003,.012*w2,.05*w1);
    // touch: a ring of characters lifts off and settles
    for(int i=0;i<4;i++){
      float age=uTime-uRipple[i].z; if(age<0.||age>2.6) continue;
      vec2 d=p.xy-uRipple[i].xy; float R=length(d), f=(R-age*.62)/.055;
      float k=exp(-f*f)*exp(-age*1.5);
      p.z+=k*(.16+.12*r1); p.xy+=d/max(R,.01)*k*.03; scale+=k*.7; spin+=k*(r2-.5)*2.;
      ink.rgb+=k*.35*(uLook==2?-1.:1.);
    }
    // opening: characters arrive from a turning cloud, face first
    float start=.15+1.5*distance(vec2(uv.x*uAspect,uv.y),vec2(uFace.x*uAspect,uFace.y))+r1*.9;
    float t=clamp((uIntro-start)/1.7,0.,1.), k=1.-pow(1.-t,4.);
    if(k<1.){
      float ang=r2*6.283+(1.-k)*(1.2+r3), rad=.22+1.05*sqrt(r3);
      vec3 far=vec3(cos(ang)*rad,(r1-.5)*1.3+sin(ang*2.)*.12,sin(ang)*rad*.7-.2);
      p=mix(far,p,k); spin+=(1.-k)*(r1-.5)*9.;
      if(t<.93) glyph=floor(hash(float(id)+floor(uTime*18.))*uGlyphs);
      alpha*=mix(.8,1.,k)*smoothstep(0.,.5,uIntro); scale*=1.+(1.-k)*.9;
    }
    vFill=(uLook==2?.55*shape.a:.34*smoothstep(0.,.5,shape.a))*k;
    // held: every character leaves its place and gathers into a beating heart
    float g=smoothstep(0.,1.,uHeart*1.7-r1*.7);
    if(g>0.){
      float a=r2*6.28318, s=sqrt(r3), beat=pow(.5+.5*sin(uTime*5.2),5.)+.5*pow(.5+.5*sin(uTime*5.2+.9),9.);
      vec2 c=vec2(16.*pow(sin(a),3.),13.*cos(a)-5.*cos(2.*a)-2.*cos(3.*a)-cos(4.*a)+2.)/17.*.34*s*(1.+.055*beat);
      float thick=sqrt(max(0.,1.-s*s)), dome=.17*thick;
      vec3 h=vec3(uCentre+c,dome);
      float lift=sin(g*3.14159);
      p=mix(p,h,g)+lift*vec3(cos(a+g*4.)*.16,sin(a+g*4.)*.10,.22*r3);
      // lit like a glossy balloon: bright upper left, deep red underneath
      vec3 hn=normalize(vec3(c*4.2*s,thick+.12)); float d1=max(dot(hn,normalize(vec3(-.5,.62,.75))),0.);
      float glow=.10+.62*d1*d1+.14*beat+(r1-.5)*.22;
      vec3 red=mix(vec3(.30,.0,.09),vec3(1.,.24,.36),clamp(glow*1.5,0.,1.))+vec3(.5,.5,.45)*pow(d1,14.);
      ink.rgb=mix(ink.rgb,uLook==2?red*.8:red,g); alpha=mix(alpha,1.,g); vFill*=1.-g;
      scale=mix(scale,1.7,g); spin+=lift*(r2-.5)*5.+g*(r1-.5)*.7;
    }
    if(uPage>.5){
      // the real photo spreads out from her face, and always shows under the lamp
      vec2 at=vec2(uv.x*uAspect,uv.y); vPhoto=uv+(corner-.5)*vec2(1.06,-1.06)/uGrid;
      float real=smoothstep(0.,.3,uReal*1.8-distance(at,vec2(uFace.x*uAspect,uFace.y))+(r1-.5)*.12*(1.-uReal));
      real=max(real,smoothstep(.20,.12,distance(at,uLampAt)+(r1-.5)*.05)*(1.-step(.001,uTurn)));
      vReal.x=real; p.z*=(1.-.8*real)*.5; scale*=1.+.06*real; vFill*=1.2;
    }
    if(uTurn>0.){
      // the sheet lifts at its free edge, curls over the spine and is gone
      float q=(p.x+uAspect*.5)/uAspect, th=3.14159*smoothstep(0.,1.,uTurn*1.45-.45*(1.-q)), X=q*uAspect, z=p.z;
      p.x=-uAspect*.5+cos(th)*X-sin(th)*z; p.z=sin(th)*X*.6+cos(th)*z;
      squash=cos(th); vReal.y=.45+.55*abs(squash); alpha*=1.-smoothstep(.55,.95,uTurn);
    }
  } else if(id>=total+int(uDust)){
    // sparks: hearts, flowers and stars placed from JavaScript
    int j=id-total-int(uDust);
    vec4 a=texelFetch(uSparks,ivec2(j,0),0), b=texelFetch(uSparks,ivec2(j,1),0);
    if(b.y<=.003){ gl_Position=vec4(2,2,2,1); return; }
    p=a.xyz; size=vec2(.6,1.)*a.w; glyph=uGlyphs+b.x; alpha=b.y; spin=b.z;
    ink.rgb=mix(vec3(1.,.27,.42),vec3(1.,.80,.52),b.w); if(uLook==2) ink.rgb*=vec3(.85,.5,.55);
  } else {
    // loose characters adrift in the colours of the room: teal window left, warm wall right
    float f=float(id-total);
    p=vec3((r1-.5)*3.4,(fract(r2+uTime*.004*(.4+r3)*uMotion)-.5)*1.9,-.75+r3*1.25);
    p.x+=sin(uTime*.11+f)*.03*uMotion;
    glyph=floor(hash(f+floor(uTime*.4+r1*9.))*uGlyphs);
    ink.rgb=mix(vec3(.18,.62,.62),vec3(.86,.62,.34),smoothstep(-.8,.8,p.x+(r2-.5)*.5));
    if(uLook==1) ink.rgb=vec3(.8,.45,.2); if(uLook==2) ink.rgb=vec3(.45,.42,.45); if(uLook==3) ink.rgb=vec3(.3,.35,.9);
    alpha=(.10+.30*r1*r1)*smoothstep(0.,2.,uIntro)*smoothstep(.95,.7,abs(p.y));
    scale=.8+r2*1.1; spin=(r3-.5)+uTime*.05*(r1-.5)*uMotion;
    if(uLook==4){                                     // rose: petals and hearts fall instead
      p.y=(fract(r2-uTime*.022*(.5+r3)*uMotion)-.5)*1.9; p.x+=sin(uTime*.6+f)*.05*uMotion;
      glyph=uGlyphs+(r3<.4?0.:1.); spin=sin(uTime*.5+f)*.8*uMotion+f;
      ink.rgb=mix(vec3(.95,.30,.48),vec3(1.,.72,.74),r1); scale*=1.25;
    }
    size=vec2(.0075,.0125);
    if(uWeather>0){
      float speed=.0, side=0.; vec3 c=vec3(1);
      if(uWeather==1){ speed=.05; side=.05; glyph=r3<.5?10.:14.; c=vec3(.86,.93,1.); alpha*=1.7; }                                     // snow
      if(uWeather==2){ speed=.75; glyph=92.; c=vec3(.62,.74,.88); size=vec2(.006,.022); alpha*=.9; }                                    // rain
      if(uWeather==3){ speed=.03; side=.07; glyph=uGlyphs+1.; c=mix(vec3(1.,.72,.25),vec3(1.,.50,.45),r1); alpha*=1.5; }                // petals
      if(uWeather==4){ speed=-.03; side=.03; glyph=uGlyphs; c=mix(vec3(1.,.30,.45),vec3(1.,.70,.66),r1); alpha*=1.3; }                  // hearts
      if(uWeather==5){ glyph=uGlyphs+2.; c=vec3(1.,.93,.75); alpha*=2.*pow(.5+.5*sin(uTime*(1.+r3*2.)*uMotion+f),4.); }                 // sparkles
      if(uWeather==6){ speed=.01; glyph=3.; float w=floor(r3*5.); c=w<1.?vec3(.35,.5,1.):w<2.?vec3(.95):w<3.?vec3(1.,.3,.28):w<4.?vec3(.3,.8,.45):vec3(1.,.82,.25); alpha*=1.4; } // flags
      p.y=(fract(r2-uTime*speed*(.6+r3*.8)*uMotion)-.5)*1.9; p.x=(r1-.5)*3.4+sin(uTime*.7+f)*side*uMotion;
      if(uWeather==6) p.x=(fract(r1+uTime*.03*(.5+r3)*uMotion)-.5)*3.4;
      alpha=min(alpha*1.5,.85); spin=uWeather==2?.08:sin(uTime*.6*uMotion+f)*.7; ink.rgb=c;
    }
  }
  vec2 q=(corner-.5)*size*scale*vec2(squash,1.); float cs=cos(spin),sn=sin(spin);
  p.xy+=vec2(q.x*cs-q.y*sn,q.x*sn+q.y*cs);
  gl_Position=uView*vec4(p,1.);
  vec2 a=vec2(mod(glyph,uAtlas.x),floor(glyph/uAtlas.x));
  vUv=(a+vec2(corner.x,1.-corner.y))/uAtlas;
  vInk=vec4(ink.rgb,alpha);
}`;

export const GLYPH_FS = `#version 300 es
precision highp float;
uniform sampler2D uAtlasTex,uPhoto; in vec2 vUv,vPhoto; in vec4 vInk; in float vFill; in vec2 vReal; out vec4 o;
void main(){ float a=max(smoothstep(.12,.72,texture(uAtlasTex,vUv,-.6).r),vFill);
  a=mix(a,1.,vReal.x)*vInk.a; o=vec4(mix(vInk.rgb,texture(uPhoto,vPhoto).rgb,vReal.x)*vReal.y*a,a); }`;

export const BLUR_FS = `#version 300 es
precision highp float; uniform sampler2D uTex; uniform vec2 uStep; in vec2 vUv; out vec4 o;
void main(){ o=texture(uTex,vUv)*.227;
  o+=(texture(uTex,vUv+uStep*1.385)+texture(uTex,vUv-uStep*1.385))*.316;
  o+=(texture(uTex,vUv+uStep*3.231)+texture(uTex,vUv-uStep*3.231))*.0703; }`;

export const FINISH_FS = `#version 300 es
precision highp float; uniform sampler2D uTex,uGlow; uniform float uTime,uPage; uniform int uLook; uniform vec2 uLampScreen; uniform vec3 uTint;
in vec2 vUv; out vec4 o;
${NOISE}
void main(){
  vec4 c=texture(uTex,vUv),g=texture(uGlow,vUv); vec2 d=vUv-.5; float vig=smoothstep(.95,.25,length(d));
  vec3 bg; float grain=hash2(gl_FragCoord.xy+fract(uTime)*61.)-.5;
  if(uLook==2 && uPage<.5){ bg=mix(vec3(.86,.82,.75),vec3(.945,.92,.87),vig); o=vec4(bg*(1.-c.a)+c.rgb+grain*.02,1); return; }
  vec3 left=vec3(.018,.075,.085),right=vec3(.085,.055,.03);
  if(uLook==1){ left=vec3(.03,.014,.008); right=left; } if(uLook==3){ left=vec3(.015,.018,.07); right=vec3(.05,.015,.06); }
  if(uLook==4){ left=vec3(.105,.026,.062); right=vec3(.075,.018,.052); }
  left=mix(left,uTint*.16,uPage); right=mix(right,uTint*.34,uPage);
  bg=mix(left,right,smoothstep(.1,.9,vUv.x))*(.35+.65*vig);
  float lamp=exp(-12.*dot(vUv-uLampScreen,vUv-uLampScreen)); bg+=lamp*(uLook==1?vec3(.09,.045,.015):vec3(.02,.018,.015));
  vec3 x=bg*(1.-c.a)+c.rgb*1.1+g.rgb*.32;
  float m=max(x.r,max(x.g,x.b)); x*=(1.-exp(-m*1.55))/max(m,.001);  // roll off brightness, keep the hue
  x=mix(x,bg*(1.-c.a)+c.rgb+g.rgb*.05*(1.-c.a),uPage);              // photos keep their own colours
  o=vec4(x*mix(mix(.72,1.,vig),1.,uPage*c.a)+grain*.022,1);
}`;
