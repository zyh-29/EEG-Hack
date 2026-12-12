"""Live 3D model of the surroundings, built from the watching cameras.

geometry_model  one network pass over several views -> depth + camera poses
geometry        numpy math: projection, alignment, match checks, gravity, voxels
mapper          keyframe map: places each camera in one shared world
coverage        which directions of the room are scanned, to guide the user
objects         detections -> 3D objects, merged across cameras and tracked
space_service   ties it together, running only while someone is viewing
"""
