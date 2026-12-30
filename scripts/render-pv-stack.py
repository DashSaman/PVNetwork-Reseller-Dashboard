# Offline asset generator. Run with Blender 4.5 in background mode or its bpy module.
import math
from pathlib import Path
import bpy
from mathutils import Vector

output = Path(__file__).resolve().parents[1] / 'public'
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.engine = 'CYCLES'
scene.cycles.samples = 12
scene.cycles.use_denoising = True
scene.render.threads_mode = 'FIXED'
scene.render.threads = 3
scene.render.film_transparent = True
scene.render.resolution_x = 960
scene.render.resolution_y = 760
scene.render.resolution_percentage = 100
scene.render.image_settings.file_format = 'WEBP'
scene.render.image_settings.color_mode = 'RGBA'
scene.render.image_settings.quality = 90
scene.world = bpy.data.worlds.new("Studio")
scene.world.color = (.18, .16, .135)
scene.view_settings.view_transform = 'AgX'
scene.view_settings.look = 'AgX - Medium High Contrast'


def material(name, rgb, metallic, roughness, glow=0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    node = m.node_tree.nodes.get('Principled BSDF')
    node.inputs['Base Color'].default_value = (*rgb, 1)
    node.inputs['Metallic'].default_value = metallic
    node.inputs['Roughness'].default_value = roughness
    if glow:
        node.inputs['Emission Color'].default_value = (*rgb, 1)
        node.inputs['Emission Strength'].default_value = glow
    return m


gold = material("Brushed gold", (.98, .51, .085), .72, .24)
bright = material("Light strip", (1, .56, .075), .26, .26, 2.4)
body = material("Anodized graphite", (.045, .043, .04), .68, .25)
inset = material("Obsidian", (.006, .006, .007), .31, .26)
titanium = material("Titanium", (.21, .19, .16), .72, .33)


def finish(o, mat, radius=0):
    o.data.materials.append(mat)
    if radius:
        bevel = o.modifiers.new("Edge", 'BEVEL')
        bevel.width = radius
        bevel.segments = 3
        bevel.harden_normals = True
        o.modifiers.new("Smooth faces", 'WEIGHTED_NORMAL')


def block(x, y, z, w, h, depth, mat, radius=0):
    bpy.ops.mesh.primitive_cube_add(size=1, location=(x, y, z))
    o = bpy.context.object
    o.dimensions = (w, h, depth)
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    finish(o, mat, radius)


def profile(points, z, depth, mat, radius=0):
    n = len(points)
    verts = [(x, y, z + dz) for dz in [0, depth] for x, y in points]
    faces = [list(range(n-1, -1, -1)), list(range(n, 2*n))]
    faces += [[i, (i+1) % n, (i+1) % n+n, i+n] for i in range(n)]
    mesh = bpy.data.meshes.new(mat.name)
    mesh.from_pydata(verts, [], faces)
    obj = bpy.data.objects.new(mat.name, mesh)
    scene.collection.objects.link(obj)
    finish(obj, mat, radius)


for z in (-.68, 0, .68):
    block(0, 0, z, 3.35, 2.86, .51, body, .105)
    block(0, 0, z-.20, 3.32, 2.83, .052, gold, .024)
    block(0, 0, z-.31, 2.93, 2.46, .22, inset, .075)
    block(0, -1.425, z+.012, 2.9, .044, .24, inset, .02)
    for i in range(13):
        block(-1.28+i*.102, -1.452, z+.013, .04, .025, .159, titanium, .008)
    for x in (.88, 1.08, 1.28):
        block(x, -1.452, z+.013, .093, .032, .062, bright, .014)
    block(1.675, 0, z+.01, .026, 2.25, .085, inset, .012)
    block(1.692, -.41, z+.01, .017, 1.38, .042, bright, .008)
    for side in (-1, 1):
        block(0, side*1.28, z+.258, 2.86, .022, .018, gold)
        block(side*1.49, 0, z+.258, .022, 2.47, .018, gold)

# Raised shield inlaid on the top plate.
shape = [(0,-1.08), (.55,-.72), (.81,-.29), (.9,.18), (.9,.72),
         (.42,.86), (0,1.08), (-.42,.86), (-.9,.72), (-.9,.18), (-.81,-.29), (-.55,-.72)]
for scale, z, depth, mat in [(1,.94,.085,gold), (.91,1.025,.038,bright), (.875,1.063,.043,inset)]:
    profile([(x*scale, y*scale) for x,y in shape], z, depth, mat, .018)
bpy.ops.mesh.primitive_cylinder_add(vertices=40, radius=.237, depth=.05, location=(0,.19,1.13))
finish(bpy.context.object, gold, .019)
profile([(-.145,-.452),(.145,-.452),(.078,.04),(-.078,.04)],1.104,.05,gold,.013)

# Bake bevels, then combine meshes by material to keep the runtime draw count small.
bpy.ops.object.select_all(action='SELECT')
bpy.ops.object.convert(target='MESH')
for mat in [gold, bright, body, inset, titanium]:
    bpy.ops.object.select_all(action='DESELECT')
    parts = [o for o in scene.objects if o.type == 'MESH' and o.active_material == mat]
    for obj in parts:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = parts[0]
    bpy.ops.object.join()
    obj = bpy.context.object
    obj.name = mat.name
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
bpy.ops.export_scene.gltf(filepath=str(output/'pv-stack.glb'), export_format='GLB', export_texcoords=False,
                          export_animations=False, export_cameras=False, export_lights=False)


def aim(obj):
    obj.rotation_euler = (Vector((0,0,.04)) - obj.location).to_track_quat('-Z','Y').to_euler()


def softbox(pos, power, size, tint):
    bpy.ops.object.light_add(type='AREA', location=pos)
    lamp = bpy.context.object
    lamp.data.energy = power
    lamp.data.shape = 'DISK'
    lamp.data.size = size
    lamp.data.color = tint
    aim(lamp)


softbox((-4,-5,7), 810, 4.8, (1,.9,.72))
softbox((5,1.5,4), 960, 4, (1,.61,.25))
softbox((-1,4,3.8), 800, 3.6, (1,.89,.73))
softbox((1,-4,1.8), 160, 3, (.83,.9,1))
bpy.ops.object.camera_add(location=(5.4,-7.3,6.6))
cam = bpy.context.object
aim(cam)
cam.data.type = 'ORTHO'
cam.data.ortho_scale = 6.28
scene.camera = cam
scene.render.filepath = str(output/'pv-stack.webp')
bpy.ops.render.render(write_still=True)
