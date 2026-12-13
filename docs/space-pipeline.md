# How the 3D space turns camera pictures into a room

A car's vision stack splits into stages: correct the cameras, find features,
look at several scales, fuse cameras into one 3D space, remember over time, then
decide what the scene contains. Recall's live 3D space follows the same shape, at
room scale and running on one Mac.

| Stage | In a self-driving stack | In Recall | Code |
|---|---|---|---|
| Rectification | Every camera mapped to a standard virtual camera | Fixed rigs: each picture is undistorted with its saved lens calibration before detection and depth. Handheld phones: depth and pose come from the geometry network | `fixed_map.rectify`, `geometry_model.py` |
| Backbone | RegNet/ResNet features per camera | YOLO-World (open vocabulary, so a user's own items can be added by name) and DA3 depth | `yolo_world_service.py`, `geometry_model.py` |
| Multi-scale neck | BiFPN keeps small distant cues and big near ones sharp | Each round adds a close-up of one half of the picture at full resolution, alternating halves. Only whole small items are taken from it; furniture comes from the full picture | `space_service._closeup`, `add_small_things` |
| 3D fusion | Attention projects 2D features into one bird's-eye space | Detections are lifted with depth into one metric, gravity-aligned room frame and merged across cameras | `objects.lift`, `merge_sightings` |
| Temporal memory | RNN queues track motion and hidden objects | A Kalman filter per landmark; people hidden behind furniture are kept for 6 s instead of 1.2 s; the floor height is remembered and only follows a change that repeats | `objects.Tracker`, `support.FloorMemory` |
| Task heads | Lanes, signs, objects, plans | Walls, tabletops, objects, and what each object stands on (`on`: floor, table, shelf, wall, hand, surface) | `layout.py`, `support.ground` |

## Nothing floats

The last step before drawing makes sure every object rests on something that is
drawn:

- Tables, chairs, beds and other furniture stand on the floor, whatever height
  noisy depth gave them. A better floor estimate doesn't lift them.
- Items rest on the table, shelf or ledge below them, or on the floor.
- An item in a person's hand, or a cabinet or monitor on a wall, stays up.
- An item seen at desk height where no desk was recognized keeps its height and
  gets a plain stand under it (`SpaceTable.inferred`), because dropping it to the
  floor would answer "where is it?" wrongly.

On the saved frames replayed through the real detector and depth model, objects
left in mid-air went from 32 of 211 to 0 of 241, and items found went from 116 to
145. A randomized test checks 80 rooms (`tests/test_space_support.py`).
