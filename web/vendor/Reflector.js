/* Planar mirror based on Three.js Reflector's reflection/oblique clipping method.
 * Three.js is MIT licensed, copyright 2010-2023 Three.js Authors. */
import { Mesh, PerspectiveCamera, Plane, Vector3, Vector4, Matrix4, WebGLRenderTarget, LinearFilter, ShaderMaterial, Color, FrontSide, HalfFloatType } from './three.module.js';

export class Reflector extends Mesh {
  constructor(geometry, options = {}) {
    // Half-float target: inside a render target three.js skips tone mapping, so
    // an 8-bit buffer clipped every highlight at 1.0 before the mirror shader
    // could tone-map anything — the reflection came out muddy and darker than
    // the room it was copying. Render linear HDR and let the mirror apply the
    // same ACES pass as the main view.
    const target = new WebGLRenderTarget(options.textureWidth || 512, options.textureHeight || 512, { minFilter: LinearFilter, magFilter: LinearFilter, type: HalfFloatType });
    const textureMatrix = new Matrix4();
    const material = new ShaderMaterial({
      uniforms: { tDiffuse: { value: target.texture }, textureMatrix: { value: textureMatrix }, color: { value: new Color(options.color || 0xcbd4ca) } },
      vertexShader: 'uniform mat4 textureMatrix; varying vec4 vUv; void main(){vUv=textureMatrix*vec4(position,1.0);gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}',
      fragmentShader: 'uniform sampler2D tDiffuse; uniform vec3 color; varying vec4 vUv; void main(){vec3 c=texture2DProj(tDiffuse,vUv).rgb;gl_FragColor=vec4(mix(c,c*color,.24),1.0);\n #include <tonemapping_fragment>\n #include <colorspace_fragment>\n}',
      side: FrontSide,
    });
    super(geometry, material);
    const virtualCamera = new PerspectiveCamera();
    const plane = new Plane(), normal = new Vector3(), reflectorPos = new Vector3(), cameraPos = new Vector3();
    const rotation = new Matrix4(), lookAt = new Vector3(0,0,-1), clip = new Vector4(), q = new Vector4();
    const view = new Vector3(), destination = new Vector3();
    this.getRenderTarget = () => target;
    this.onBeforeRender = (renderer, scene, camera) => {
      reflectorPos.setFromMatrixPosition(this.matrixWorld); cameraPos.setFromMatrixPosition(camera.matrixWorld);
      rotation.extractRotation(this.matrixWorld); normal.set(0,0,1).applyMatrix4(rotation);
      view.subVectors(reflectorPos,cameraPos);
      if (view.dot(normal) > 0) return;
      view.reflect(normal).negate().add(reflectorPos);
      rotation.extractRotation(camera.matrixWorld);lookAt.set(0,0,-1).applyMatrix4(rotation).add(cameraPos);
      destination.subVectors(reflectorPos,lookAt).reflect(normal).negate().add(reflectorPos);
      virtualCamera.position.copy(view);virtualCamera.up.set(0,1,0).applyMatrix4(rotation).reflect(normal);
      virtualCamera.lookAt(destination);virtualCamera.far=camera.far;virtualCamera.updateMatrixWorld();
      virtualCamera.projectionMatrix.copy(camera.projectionMatrix);
      textureMatrix.set(.5,0,0,.5,0,.5,0,.5,0,0,.5,.5,0,0,0,1);
      textureMatrix.multiply(virtualCamera.projectionMatrix).multiply(virtualCamera.matrixWorldInverse).multiply(this.matrixWorld);
      plane.setFromNormalAndCoplanarPoint(normal,reflectorPos).applyMatrix4(virtualCamera.matrixWorldInverse);
      clip.set(plane.normal.x,plane.normal.y,plane.normal.z,plane.constant);
      const projection = virtualCamera.projectionMatrix, p=projection.elements;
      q.x=(Math.sign(clip.x)+p[8])/p[0];q.y=(Math.sign(clip.y)+p[9])/p[5];q.z=-1;q.w=(1+p[10])/p[14];
      clip.multiplyScalar(2/clip.dot(q));p[2]=clip.x;p[6]=clip.y;p[10]=clip.z+1-(options.clipBias||0);p[14]=clip.w;
      const oldTarget=renderer.getRenderTarget(), oldXr=renderer.xr.enabled, oldShadow=renderer.shadowMap.autoUpdate;
      this.visible=false;renderer.xr.enabled=false;renderer.shadowMap.autoUpdate=false;
      try { renderer.setRenderTarget(target);renderer.state.buffers.depth.setMask(true);if(!renderer.autoClear)renderer.clear();renderer.render(scene,virtualCamera); }
      finally { this.visible=true;renderer.xr.enabled=oldXr;renderer.shadowMap.autoUpdate=oldShadow;renderer.setRenderTarget(oldTarget);if(camera.viewport)renderer.state.viewport(camera.viewport); }
    };
  }
}
