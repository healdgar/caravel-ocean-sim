"""Peak isometric force of human muscles, per side, from published measurements.

The BodyParts3D muscle meshes place every muscle but are not sound for size: they total 20.8 L where a 76 kg man
carries about 28 L of muscle, and single muscles are off by -56% (gluteus maximus) to +137% (long head of biceps
femoris); the back and neck muscles are thin slivers. A muscle named here takes its peak force from the table and
shares it among its lines of action as the mesh divides them; a muscle not named keeps its mesh-volume force.

Sources (figures copied from the papers' tables, fetched 2026-12-19):
  LEG    Rajagopal et al. 2016, "Full-body musculoskeletal model for muscle-driven simulation of human gait", IEEE
         Trans Biomed Eng 63(10), Table I: optimal force (N) of a 75 kg, 1.70 m model at 60 N/cm2, from the MRI muscle
         volumes of 24 young adults (Handsfield et al. 2014) and cadaver fibre lengths (Ward et al. 2009).
  ARM    Holzbaur, Murray & Delp 2005 (Ann Biomed Eng 33) as tabulated by Saul et al. 2015 (Comput Methods Biomech
         Biomed Engin 18), Table 1: peak force (N).
  NECK   Kamibayashi & Richmond 1998, "Morphometry of human neck muscles", Spine 23(12), Table 1: mean PCSA (cm2) of
         ten cadavers.
  TRUNK  Christophy et al. 2012, "A musculoskeletal model for the lumbar spine", Biomech Model Mechanobiol 11, PCSA
         (mm2, one side) per muscle group as tabulated in M. Christophy's thesis (UC Berkeley 2010), Table 4.1.
PCSA becomes force at SPECIFIC_TENSION (60 N/cm2, the figure the leg table was built with).
"""

SPECIFIC_TENSION = 60.0  # N/cm2

# name (as in BodyParts3D, without left/right) or tuple of names that share one figure -> peak force, N
LEG = {
    "adductor brevis": 626, "adductor longus": 917, "adductor magnus": 1791, "adductor minimus": 597,  # magnus: distal+ischial+middle; minimus: proximal part
    "long head of biceps femoris": 1313, "short head of biceps femoris": 557,
    "extensor digitorum longus": 603, "extensor hallucis longus": 286, "flexor digitorum longus": 423, "flexor hallucis longus": 908,
    "lateral head of gastrocnemius": 1575, "medial head of gastrocnemius": 3116,
    "gluteus maximus": 984 + 1406 + 948, "gluteus medius": 1093 + 765 + 871, "gluteus minimus": 374 + 395 + 447,
    "gracilis": 281, "iliacus": 1021, "fibularis brevis": 521, "fibularis longus": 1115, "piriformis": 1030, "psoas major": 1427,
    "rectus femoris": 2192, "sartorius": 249, "semimembranosus": 2201, "semitendinosus": 591, "soleus": 6195,
    "tensor fasciae latae": 411, "tibialis anterior": 1227, "tibialis posterior": 1730,
    "vastus intermedius": 1697, "vastus lateralis": 5149, "vastus medialis": 2748,
}
ARM = {
    # Partition total Holzbaur/Saul deltoid force (2524 N) across BodyParts3D's three anatomical heads by mesh volume
    # (Saul's anterior/middle/posterior split put 88% in DELT1+DELT2 and only 8% in DELT3, starving shoulder extension).
    ("clavicular part of deltoid", "acromial part of deltoid", "spinal part of deltoid"): 1218.9 + 1103.5 + 201.6,
    "supraspinatus": 499.2, "infraspinatus muscle": 1075.8, "subscapularis": 1306.9, "teres minor": 269.5, "teres major": 144.0,
    "clavicular part of pectoralis major": 444.3, "sternocostal part of pectoralis major": 658.3, "abdominal part of pectoralis major": 498.1,
    "latissimus dorsi": 290.5 + 317.5 + 189.0, "coracobrachialis": 208.2,
    "long head of triceps brachii": 771.8, "lateral head of triceps brachii": 717.5, "medial head of triceps brachii": 717.5,
    "anconeus": 283.2, "supinator": 379.6, "long head of biceps brachii": 525.1, "short head of biceps brachii": 316.8,
    "brachialis": 1177.4, "brachioradialis": 276.0,
    "extensor carpi radialis longus": 337.3, "extensor carpi radialis brevis": 252.5, "extensor carpi ulnaris": 192.9,
    "flexor carpi radialis": 407.9, ("humeral head of flexor carpi ulnaris", "ulnar head of flexor carpi ulnaris"): 479.8,
    "palmaris longus": 101.0, ("humeral head of pronator teres", "ulnar head of pronator teres"): 557.2, "pronator quadratus": 284.7,
    "flexor digitorum superficialis": 75.3 + 171.2 + 258.8 + 162.5, "flexor digitorum profundus": 236.8 + 172.9 + 212.4 + 197.3,
    "extensor digitorum": 39.4 + 109.2 + 94.4 + 48.8, "extensor digiti minimi": 72.4, "extensor indicis": 47.3,
    "extensor pollicis longus": 88.3, "extensor pollicis brevis": 46.0, "flexor pollicis longus": 201.0, "abductor pollicis longus": 116.7,
}
NECK_PCSA = {  # cm2
    # Partition total Kamibayashi trapezius PCSA (16.62 cm2) across descending/transverse/ascending by BodyParts3D volume
    # (Kamibayashi's neck-only dissection assigned just 1.96 cm2 to descending trapezius, forcing ~98% resting clench).
    "sternocleidomastoid": 3.72, ("descending part of trapezius", "transverse part of trapezius", "ascending part of trapezius"): 1.96 + 10.77 + 3.89,
    ("rhomboid major", "rhomboid minor"): 5.84,
    "rectus capitis posterior major": 0.93, "rectus capitis posterior minor": 0.50, "obliquus capitis superior": 1.03,
    "longus capitis": 0.92, ("splenius capitis", "splenius cervicis"): 4.26, "semispinalis capitis": 5.40,
    "scalenus anterior": 1.45, "scalenus medius": 2.00, "scalenus posterior": 1.55, "levator scapulae": 2.18,
    "hyoid strap": 1.50,  # Vasavada et al. 1998: infrahyoid (sternohyoid/omohyoid/sternothyroid) + suprahyoid chain (~90 N/side)
}
TRUNK_PCSA = {  # cm2
    "quadratus lumborum": 4.34, "rectus abdominis": 5.67, "multifidus": 10.58, "internal oblique": 13.45, "external oblique": 15.75,
    "longissimus thoracis": 16.08, "iliocostalis lumborum": 11.80,
}


def strength_table():
    """{tuple of names: (peak force N, source tag)}"""
    out = {}
    for table, tag, scale in ((LEG, "Rajagopal 2016", 1.0), (ARM, "Holzbaur 2005", 1.0), (NECK_PCSA, "Kamibayashi 1998", SPECIFIC_TENSION), (TRUNK_PCSA, "Christophy 2012", SPECIFIC_TENSION)):
        for k, v in table.items():
            out[k if isinstance(k, tuple) else (k,)] = (v * scale, tag)
    return out
