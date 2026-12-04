// One particle per cell. Off screen (size 0) until its cell is released and after it lands.
in vec2 aCell;
in vec4 aRand;
uniform float uCellPx;
uniform float uCamDist;
out vec3 vColor;
out float vShape;

void main() {
  float lt = clamp((u_progress - releaseAt(aCell)) / FLIGHT, 0.0, 1.0);
  if (lt <= 0.0 || lt >= 1.0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    return;
  }

  float arc = sin(3.14159265 * lt); // 0 at take-off and landing, 1 mid-flight
  vec3 pos = vec3((aCell.x - 0.5) * uAspect, aCell.y - 0.5, 0.0);

  // A vortex about the frame's centre (back to 0 at landing).
  float ang = arc * (1.2 + aRand.x * 2.4) * (1.0 - 0.25 * length(pos.xy));
  float s = sin(ang), c = cos(ang);
  pos.xy = mat2(c, -s, s, c) * pos.xy;

  // Turbulence, depth and a little wind.
  vec3 seed = vec3(aCell * 3.0, u_time * 0.25 + aRand.y * 10.0);
  vec3 turb = vec3(snoise(seed), snoise(seed + 17.0), snoise(seed + 31.0));
  pos += turb * vec3(0.22, 0.22, 0.35) * arc;
  pos.z += arc * (0.05 + aRand.z * 0.3);
  pos.x += arc * 0.18 * (aRand.w - 0.3);

  // Colour: the outgoing clip at take-off, the incoming on landing, energised mid-flight.
  vec3 ca = texture(u_from, aCell).rgb;
  vec3 cb = texture(u_to, aCell).rgb;
  vec3 col = mix(ca, cb, smoothstep(0.35, 0.65, lt));
  vec3 energy = mix(vec3(0.35, 0.65, 1.0), vec3(1.0, 0.45, 0.9), aRand.y);
  col = mix(col, energy * (0.3 + dot(col, vec3(0.333))), arc * 0.25);
  // A few sparks run hot enough to bloom; the rest stay close to the source colour.
  float spark = step(0.9, aRand.z);
  vColor = col * (1.0 + arc * (0.15 + spark * 1.8));
  vShape = smoothstep(0.0, 0.15, min(lt, 1.0 - lt));

  vec4 mv = u_view * vec4(pos, 1.0);
  gl_Position = u_projection * mv;
  float size = uCellPx * 1.08 * mix(1.0, 0.45 + aRand.x * 0.9, arc);
  gl_PointSize = size * (uCamDist / -mv.z);
}
