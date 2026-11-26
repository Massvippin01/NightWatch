import json
import os
import sys

from django.db import transaction
from rest_framework.authtoken.models import Token
from users.models import FFAdminUser
from organisations.models import Organisation, OrganisationRole
from projects.models import Project
from environments.models import Environment, EnvironmentAPIKey
from features.models import Feature, FeatureState
from features.feature_types import MULTIVARIATE
from features.multivariate.models import MultivariateFeatureOption, MultivariateFeatureStateValue
from experimentation.models import (
    WarehouseConnection,
    WarehouseType,
    WarehouseConnectionStatus,
    Metric,
    MetricDirection,
    Experiment,
    ExperimentStatus,
    ExperimentMetric,
    ExpectedDirection,
)
from experimentation.services import apply_experiment_rollout
from experimentation.dataclasses import RolloutSpec, AuthorData
from features.future.types import Variant

with transaction.atomic():
    # 1. Admin user & token
    user, created = FFAdminUser.objects.get_or_create(
        email="admin@nightwatch.local",
        defaults={
            "first_name": "Nightwatch",
            "last_name": "Admin",
            "is_staff": True,
            "is_superuser": True,
        }
    )
    if created:
        user.set_password("password123")
        user.save()
    token, _ = Token.objects.get_or_create(user=user)

    # 2. Organisation
    org, _ = Organisation.objects.get_or_create(name="Nightwatch")
    org.users.add(user, through_defaults={"role": OrganisationRole.ADMIN.name})

    # 3. Project
    project, _ = Project.objects.get_or_create(name="Nightwatch Demo", organisation=org)

    # 4. Environment
    env, _ = Environment.objects.get_or_create(
        name="Production",
        project=project,
    )

    # 5. Server-side key
    server_key, _ = EnvironmentAPIKey.objects.get_or_create(
        environment=env,
        name="Nightwatch Server Key",
    )

    # 6. Warehouse connection
    wh, _ = WarehouseConnection.objects.get_or_create(
        environment=env,
        warehouse_type=WarehouseType.POSTGRES,
        defaults={
            "name": "Local Postgres",
            "config": {"source": "flagsmith_database"},
            "status": WarehouseConnectionStatus.CONNECTED,
        }
    )

    # 7. Metrics
    metric_error, _ = Metric.objects.get_or_create(
        environment=env,
        name="error",
        defaults={
            "aggregation": "occurrence",
            "direction": MetricDirection.DOWN,
            "definition": {"version": 1, "event": "error"},
        }
    )

    metric_checkout, _ = Metric.objects.get_or_create(
        environment=env,
        name="checkout",
        defaults={
            "aggregation": "occurrence",
            "direction": MetricDirection.UP,
            "definition": {"version": 1, "event": "checkout"},
        }
    )

    # 8. Feature flag: new_checkout
    feature, f_created = Feature.objects.get_or_create(
        project=project,
        name="new_checkout",
        defaults={
            "type": MULTIVARIATE,
            "default_enabled": True,
            "initial_value": "control",
            "description": "Checkout experience rollout",
        }
    )

    # Multivariate options: treatment
    mv_option, _ = MultivariateFeatureOption.objects.get_or_create(
        feature=feature,
        type="unicode",
        string_value="treatment",
        defaults={
            "default_percentage_allocation": 50.0,
        }
    )

    # Ensure FeatureState in env
    fs = FeatureState.objects.filter(feature=feature, environment=env).first()
    if fs:
        fs.enabled = True
        fs.save()
        MultivariateFeatureStateValue.objects.get_or_create(
            feature_state=fs,
            multivariate_feature_option=mv_option,
            defaults={"percentage_allocation": 50.0}
        )

    # 9. Create experiment if not exists
    exp = Experiment.objects.filter(feature=feature, environment=env).first()
    if not exp:
        exp = Experiment.objects.create(
            environment=env,
            feature=feature,
            name="new_checkout_experiment",
            hypothesis="Treatment checkout increases conversions without increasing errors",
            status=ExperimentStatus.CREATED,
        )
        ExperimentMetric.objects.create(
            experiment=exp,
            metric=metric_error,
            expected_direction=ExpectedDirection.NOT_INCREASE,
        )
        ExperimentMetric.objects.create(
            experiment=exp,
            metric=metric_checkout,
            expected_direction=ExpectedDirection.INCREASE,
        )

        # Apply initial rollout (10% enrolled, 50/50 variant split)
        rollout_spec = RolloutSpec(
            enabled=True,
            rollout_percentage=10,
            feature_state_value="control",
            value_type="string",
            variants=[Variant(id=mv_option.id, weight=50.0)],
            author=AuthorData.from_user(user),
        )
        apply_experiment_rollout(exp, rollout_spec)

        # Start experiment
        exp.status = ExperimentStatus.RUNNING
        exp.save()

output = {
    "user_email": user.email,
    "user_token": token.key,
    "org_id": org.id,
    "project_id": project.id,
    "environment_name": env.name,
    "environment_api_key": env.api_key,
    "server_side_key": server_key.key,
    "warehouse_id": wh.id,
    "metric_error_id": metric_error.id,
    "metric_checkout_id": metric_checkout.id,
    "feature_id": feature.id,
    "treatment_option_id": mv_option.id,
    "experiment_id": exp.id,
    "experiment_status": exp.status,
}

print("---NIGHTWATCH_SETUP_RESULT---")
print(json.dumps(output, indent=2))
